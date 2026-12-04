/**
 * Sample history for an existing operator, so the overview, revenue and reports have something to show:
 *   SEED_PASSWORD="..." node scripts/seed-history.js [owner-email] [days]
 * For each of the last `days` days (default 60): 8 trips on 4 routes (existing trips of that day are reused), counter
 * bookings paid in cash / transfer (busier at weekends and in recent weeks), fuel and toll costs, parcels on the
 * routes that have parcel rates, then every trip is completed. Everything goes through the real API (in-process),
 * then the timestamps are moved back to when it would have happened (payments before departure, arrival after).
 * Also sells a few seats on today's and tomorrow's trips. Refuses to run twice (looks for old payments);
 * ONLY_TODAY=1 skips the history and only sells seats from today to 3 days ahead (40% paid at boarding).
 */
process.env.RATE_LIMIT = 'off';
const mongoose = require('mongoose');
const request = require('supertest');
const config = require('../src/config');
const app = require('../src/app');
const models = require('../src/models');
const tenant = require('../src/lib/tenant');
const T = require('../src/lib/time');

const EMAIL = process.argv[2] || process.env.SEED_ADMIN_EMAIL || 'quantri@nhaxevietnam.vn';
const DAYS = Number(process.argv[3]) || 60;
const PASSWORD = process.env.SEED_PASSWORD;

// deterministic randomness: the same run gives the same data
let seed = 20261203;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (a) => a[Math.floor(rand() * a.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
const shuffle = (a) => {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
};
const minutes = (date, m) => new Date(date.getTime() + m * 60000);

let token = '';
async function call(method, path, body) {
  const res = await request(app)[method](`/v1/${path}`).set('Accept-Language', 'vi').set('Authorization', `Bearer ${token}`).send(body || {});
  if (res.status >= 300) throw new Error(`${method.toUpperCase()} ${path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
  return res.body;
}

// regular customers: people come back
const FAMILY = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Vũ', 'Đặng', 'Bùi', 'Đỗ', 'Ngô', 'Dương', 'Lý', 'Phan', 'Trịnh', 'Đinh'];
const MIDDLE = ['Văn', 'Thị', 'Minh', 'Thu', 'Quốc', 'Thanh', 'Đức', 'Ngọc', 'Hồng', 'Hữu', 'Kim', 'Bảo', 'Gia'];
const GIVEN = ['An', 'Bình', 'Châu', 'Dũng', 'Giang', 'Hà', 'Hải', 'Hạnh', 'Hiếu', 'Hoa', 'Hùng', 'Huyền', 'Khánh', 'Lan', 'Linh', 'Long', 'Mai', 'Nam', 'Nga', 'Ngân', 'Phong', 'Phương', 'Quân', 'Sơn', 'Tâm', 'Thảo', 'Trang', 'Trung', 'Tú', 'Tuấn', 'Vân', 'Việt', 'Yến'];
const PEOPLE = Array.from({ length: 180 }, (_, i) => [`${pick(FAMILY)} ${pick(MIDDLE)} ${pick(GIVEN)}`, `09${String(10000000 + i * 437113 + between(0, 400000)).slice(-8)}`]);

const PLACES = {
  'Hà Nội': ['25 Trần Duy Hưng, Cầu Giấy', '99 Nguyễn Trãi, Thanh Xuân', '70 Kim Mã, Ba Đình', '12 Láng Hạ, Đống Đa', '6 Phạm Hùng, Nam Từ Liêm', '88 Giải Phóng, Hoàng Mai', '45 Nguyễn Chí Thanh, Đống Đa', '3 Tây Sơn, Đống Đa', '150 Xuân Thủy, Cầu Giấy', '18 Lê Văn Lương, Thanh Xuân', 'Bến xe Giáp Bát, Hoàng Mai', '210 Nguyễn Văn Cừ, Long Biên'],
  'Thái Bình': ['5 Lý Bôn, TP Thái Bình', '102 Quang Trung, TP Thái Bình', '14 Trần Hưng Đạo, TP Thái Bình', 'Thị trấn Diêm Điền, Thái Thụy', '8 Trần Phú, TP Thái Bình', 'Thị trấn Tiền Hải, Tiền Hải', '27 Hai Bà Trưng, TP Thái Bình'],
  'Hải Phòng': ['12 Lạch Tray, Ngô Quyền', '45 Điện Biên Phủ, Hồng Bàng', '8 Hoàng Diệu, Hồng Bàng', '120 Văn Cao, Ngô Quyền', '33 Tô Hiệu, Lê Chân', 'Bến xe Cầu Rào, Dương Kinh'],
  'Ninh Bình': ['15 Trần Hưng Đạo, TP Ninh Bình', '21 Hoa Lư, TP Ninh Bình', 'Khu du lịch Tràng An, Hoa Lư', '9 Lê Hồng Phong, TP Ninh Bình', 'Tam Cốc, Hoa Lư'],
};
const PARCELS = [['Quần áo, đồ dùng', 'small', 3], ['Thực phẩm khô', 'medium', 8], ['Giấy tờ', 'small', 1], ['Bánh kẹo, đặc sản', 'medium', 6], ['Linh kiện điện tử', 'small', 2], ['Thùng hoa quả', 'large', 18]];
const LABELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2', 'D3'];

async function main() {
  if (!PASSWORD) throw new Error('set SEED_PASSWORD to the password of the owner account');
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.mongoUri);
  const login = await request(app).post('/v1/auth/login').send({ email: EMAIL, password: PASSWORD, deviceName: 'seed-history' });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  token = login.body.tokens.accessToken;
  const op = (await models.Account.findOne({ email: EMAIL }).lean()).operatorId;
  const scoped = (fn) => tenant.run(op, fn);

  const old = T.localToUtc(T.addDays(T.today(), -21));
  if (!process.env.ONLY_TODAY && await scoped(() => models.PaymentRecord.exists({ recordedAt: { $lt: old } }))) {
    console.log('This operator already has history older than 3 weeks: nothing done.');
    return mongoose.disconnect();
  }

  const vehicles = (await call('get', 'manage/vehicles?limit=100')).items;
  const staff = (await call('get', 'admin/staff?limit=100')).items;
  const car = (plate) => vehicles.find((v) => v.plateNo === plate);
  const driver = (name) => staff.find((s) => s.name === name);
  const province = async (name) => (await models.Province.findOne({ name }).lean())._id;
  const P = {};
  for (const n of Object.keys(PLACES)) P[n] = await province(n);
  const plans = [
    ['Hà Nội', 'Thái Bình', '06:00', 150, 250000, '29B-000.01', 'Trần Văn Lái', 80000],
    ['Thái Bình', 'Hà Nội', '09:30', 150, 250000, '29B-000.02', 'Lê Văn Xe', 80000],
    ['Hà Nội', 'Thái Bình', '13:00', 150, 250000, '29B-000.01', 'Trần Văn Lái', 80000],
    ['Thái Bình', 'Hà Nội', '17:00', 150, 250000, '29B-000.02', 'Lê Văn Xe', 80000],
    ['Hà Nội', 'Hải Phòng', '07:00', 120, 180000, '29B-000.03', 'Nguyễn Văn Tuấn', 120000],
    ['Hải Phòng', 'Hà Nội', '15:30', 120, 180000, '29B-000.03', 'Nguyễn Văn Tuấn', 120000],
    ['Hà Nội', 'Ninh Bình', '08:00', 100, 150000, '29B-000.04', 'Hoàng Đức Minh', 90000],
    ['Ninh Bình', 'Hà Nội', '16:00', 100, 150000, '29B-000.04', 'Hoàng Đức Minh', 90000],
  ].map(([from, to, time, mins, price, plate, name, toll]) => ({ from, to, time, mins, price, toll, v: car(plate), d: driver(name) }));
  if (plans.some((p) => !p.v || !p.d)) throw new Error('expected vehicles 29B-000.01..04 and their drivers (seed-demo data)');

  const stats = { trips: 0, reused: 0, bookings: 0, parcels: 0, errors: 0 };
  const touched = []; // { tripId, departAt, mins, bookingIds, parcelIds }

  async function sell(trip, free, fill, when, later = 0) {
    const target = Math.min(free.length, Math.round(9 * fill) - (9 - free.length));
    const seats = shuffle(free).slice(0, Math.max(0, target));
    const ids = [];
    while (seats.length) {
      const size = Math.min(seats.length, rand() < 0.5 ? 1 : rand() < 0.7 ? 2 : 3);
      const group = seats.splice(0, size);
      const who = pick(PEOPLE);
      const r = rand();
      // `later`: share booked now and paid at boarding ("chờ thu")
      const pay = rand() < later ? {} : r < 0.03 ? { payMethod: 'free', compReason: 'Khách quen đi nhiều lần' } : { payMethod: r < 0.64 ? 'cash' : 'transfer' };
      try {
        const b = await call('post', 'manage/bookings', {
          tripId: trip.id,
          pickup: { address: `${pick(PLACES[when.from])}, ${when.from}`, note: rand() < 0.3 ? 'Gọi trước khi đến 10 phút' : '' },
          drop: { address: `${pick(PLACES[when.to])}, ${when.to}` },
          seats: group.map((id) => ({ seatId: id, passengerName: who[0] })),
          guest: { name: who[0], phone: who[1] },
          ...pay,
        });
        ids.push(b.id);
        stats.bookings += 1;
      } catch (e) {
        stats.errors += 1;
        if (stats.errors < 6) console.warn(e.message);
      }
    }
    return ids;
  }

  async function day(k) {
    const date = T.addDays(T.today(), -k);
    const w = T.weekday(date);
    const trend = (DAYS - k) / DAYS;
    const weekend = { 5: 0.14, 6: 0.1, 0: 0.18 }[w] || 0;
    const existing = (await call('get', `manage/trips?from=${date}&to=${date}&limit=100`)).items;
    for (const p of plans) {
      const name = `${p.from} → ${p.to}`;
      let trip = existing.find((t) => t.departTime === p.time && (t.route?.name || '') === name && t.status !== 'cancelled');
      let free = LABELS;
      try {
        if (trip) {
          if (trip.status === 'completed') continue;
          stats.reused += 1;
          free = (await call('get', `manage/trips/${trip.id}/seats`)).seats.filter((s) => s.state === 'free' && LABELS.includes(s.label)).map((s) => s.label);
        } else {
          trip = await call('post', 'manage/trips', {
            fromProvinceId: P[p.from], toProvinceId: P[p.to], durationMinutes: p.mins, date, departTime: p.time,
            vehicleId: p.v.id, driverId: p.d.id, basePrice: p.price, driverPay: 300000,
          });
          stats.trips += 1;
        }
      } catch (e) {
        stats.errors += 1;
        if (stats.errors < 6) console.warn(e.message);
        continue;
      }
      const busy = (p.from === 'Hà Nội' && p.time < '09:00') || (p.to === 'Hà Nội' && p.time >= '15:00') ? 0.06 : 0;
      const fill = Math.max(0.15, Math.min(1, 0.36 + 0.3 * trend + weekend + busy + (rand() - 0.5) * 0.28));
      const bookingIds = await sell(trip, free, fill, p);
      await call('post', `manage/trips/${trip.id}/expenses`, { category: 'fuel', amount: Math.round((p.mins * 5200 + between(-60, 60) * 1000) / 1000) * 1000, note: 'Đổ dầu' });
      await call('post', `manage/trips/${trip.id}/expenses`, { category: 'toll', amount: p.toll, note: 'Phí cao tốc' });
      const parcelIds = [];
      if (p.from === 'Thái Bình' || p.to === 'Thái Bình') {
        for (let i = between(0, 2); i > 0; i -= 1) {
          const [text, size, kg] = pick(PARCELS);
          const sender = pick(PEOPLE);
          const receiver = pick(PEOPLE);
          try {
            const x = await call('post', 'manage/parcels', {
              routeId: trip.route?.id || trip.routeId, date, tripId: trip.id, descriptionText: text, weightKg: kg, sizeClass: size,
              sender: { name: sender[0], phone: sender[1] }, receiver: { name: receiver[0], phone: receiver[1], addressText: `${pick(PLACES[p.to])}, ${p.to}` }, payMethod: rand() < 0.6 ? 'cash' : 'transfer',
            });
            await call('post', `manage/parcels/${x.id}/status`, { status: 'loaded' });
            await call('post', `manage/parcels/${x.id}/status`, { status: 'arrived' });
            await call('post', `manage/parcels/${x.id}/handover`, { code: x.handoverCode, receiverName: receiver[0] });
            parcelIds.push(x.id);
            stats.parcels += 1;
          } catch (e) {
            stats.errors += 1;
            if (stats.errors < 6) console.warn(e.message);
          }
        }
      }
      await call('post', `manage/trips/${trip.id}/status`, { status: 'completed' });
      touched.push({ tripId: trip.id, departAt: new Date(trip.departAt), mins: p.mins, bookingIds, parcelIds });
    }
  }

  // a few days at a time
  const queue = Array.from({ length: process.env.ONLY_TODAY ? 0 : DAYS }, (_, i) => DAYS - i);
  let done = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      await day(queue.shift());
      done += 1;
      if (done % 10 === 0) console.log(`${done}/${DAYS} days`);
    }
  }));

  // move the timestamps back to when it would have happened
  await scoped(async () => {
    const M = models;
    for (const t of touched) {
      const left = minutes(t.departAt, between(0, 8));
      const arrived = minutes(left, t.mins + between(-5, 20));
      await M.Trip.updateOne({ _id: t.tripId }, { $set: { actualDepartAt: left, actualArriveAt: arrived, completedAt: arrived, updatedAt: arrived } });
      await M.TripExpense.updateMany({ tripId: t.tripId }, { $set: { createdAt: arrived, updatedAt: arrived } });
      for (const id of t.bookingIds) {
        // half are sold on the day, the rest one to three days before
        const at = minutes(t.departAt, -(rand() < 0.5 ? between(40, 300) : between(1, 3) * 1440 + between(-180, 180)));
        await M.Booking.updateOne({ _id: id }, { $set: { createdAt: at, confirmedAt: at, updatedAt: arrived, paidAt: at } });
        await M.Booking.updateOne({ _id: id, paidAmount: 0 }, { $set: { paidAt: null } });
        await M.Booking.updateOne({ _id: id, status: 'completed' }, { $set: { completedAt: arrived } });
        await M.PaymentRecord.updateMany({ orderId: id }, { $set: { recordedAt: at } });
        await M.OrderEvent.updateMany({ orderId: id }, { $set: { at } });
      }
      for (const id of t.parcelIds) {
        const at = minutes(t.departAt, -between(30, 240));
        const handed = minutes(arrived, between(20, 600));
        await M.Parcel.updateOne({ _id: id }, { $set: { createdAt: at, arrivedAt: arrived, deliveredAt: handed, updatedAt: handed } });
        await M.PaymentRecord.updateMany({ orderId: id }, { $set: { recordedAt: at } });
        await M.OrderEvent.updateMany({ orderId: id }, { $set: { at } });
      }
    }
  });

  // today and the next days: seats sold at the counter, some booked now and paid at boarding
  for (const [i, date] of (process.env.SKIP_TODAY ? [] : [0, 1, 2, 3].map((d) => [d, T.addDays(T.today(), d)]))) {
    const trips = (await call('get', `manage/trips?from=${date}&to=${date}&limit=100`)).items.filter((t) => ['scheduled', 'open'].includes(t.status));
    for (const trip of trips.slice(0, 5)) {
      const [from, to] = (trip.route?.name || '').split(' → ');
      if (!PLACES[from] || !PLACES[to]) continue;
      const free = (await call('get', `manage/trips/${trip.id}/seats`)).seats.filter((s) => s.state === 'free' && LABELS.includes(s.label)).map((s) => s.label);
      await sell(trip, free, [0.85, 0.8, 0.55, 0.35][i], { from, to }, 0.4);
    }
  }

  console.log(`Done: ${stats.trips} trips created, ${stats.reused} reused, ${stats.bookings} bookings, ${stats.parcels} parcels, ${stats.errors} errors.`);
  return mongoose.disconnect();
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
