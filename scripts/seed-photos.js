#!/usr/bin/env node
/**
 * Sample pictures for an operator: one cover and one road photo per vehicle (matched by colour)
 * and a few company activity photos for the overview. Pictures are read from a folder:
 *   xe_<den|trang|xam|xanh|bac|do>_1.jpg, xe_<colour>_2.jpg, hd_*.jpg
 *
 * Usage: PUBLIC_BASE_URL=https://seatrouteapi.vercel.app SEED_PASSWORD=... \
 *        node scripts/seed-photos.js <folder> [email]
 * Skips vehicles that have photos (REDO_VEHICLES=1 replaces them) and company photos when some exist.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const request = require('supertest');
const config = require('../src/config');
const app = require('../src/app');

const DIR = process.argv[2];
const EMAIL = process.argv[3] || process.env.SEED_ADMIN_EMAIL || 'quantri@nhaxevietnam.vn';
const PASSWORD = process.env.SEED_PASSWORD;

const COLOURS = { 'đen': 'den', 'trắng': 'trang', 'xám': 'xam', 'bạc': 'xam', 'xanh': 'xanh', 'đỏ': 'xanh' };
const ACTIVITY = [
  ['hd_xuat_ben.jpg', 'Chuyến 06:00 Hà Nội – Thái Bình xuất bến, khách lên xe đúng giờ', 1],
  ['hd_don_khach.jpg', 'Đón khách tận nhà trong nội thành, hành lý được nhân viên hỗ trợ', 2],
  ['hd_gui_hang.jpg', 'Quầy nhận gửi hàng: cân, dán mã và giao trong ngày', 3],
  ['hd_doi_xe.jpg', 'Đội xe Limousine 9–11 chỗ tại bãi trước giờ chạy', 4],
  ['hd_bao_duong.jpg', 'Bảo dưỡng định kỳ mỗi 5.000 km tại xưởng đối tác', 5],
  ['hd_chuyen_toi.jpg', 'Chuyến tối Hải Phòng – Hà Nội, xe sạch, đèn đọc sách từng ghế', 6],
];

let token = '';
async function call(method, p, body) {
  const res = await request(app)[method](`/v1/${p}`).set('Authorization', `Bearer ${token}`).send(body || {});
  if (res.status >= 300) throw new Error(`${method.toUpperCase()} ${p} -> ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
  return res.body;
}
const items = (b) => (Array.isArray(b) ? b : b.items || b.data || []);
const upload = async (file) => (await call('post', 'manage/media', {
  data: fs.readFileSync(path.join(DIR, file)).toString('base64'),
  mime: 'image/jpeg',
})).url;

async function main() {
  if (!DIR || !fs.existsSync(DIR)) throw new Error('give the folder with the pictures');
  if (!PASSWORD) throw new Error('set SEED_PASSWORD to the password of the owner account');
  if (!config.publicBaseUrl) throw new Error('set PUBLIC_BASE_URL so the stored links work from the app');
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.mongoUri);
  const login = await request(app).post('/v1/auth/login').send({ email: EMAIL, password: PASSWORD, deviceName: 'seed-photos' });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  token = login.body.tokens.accessToken;

  const hasCompany = items(await call('get', 'manage/company-photos')).length > 0;

  // vehicles carry no colour on the server: use it when present, else rotate by plate
  const vehicles = items(await call('get', 'manage/vehicles?limit=100')).sort((a, b) => String(a.plateNo).localeCompare(String(b.plateNo)));
  const cycle = ['den', 'trang', 'xam', 'xanh'];
  for (const [i, v] of vehicles.entries()) {
    if ((v.photos || []).length && !process.env.REDO_VEHICLES) continue;
    for (const u of v.photos || []) {
      const id = String(u).split('/media/')[1];
      if (id) await call('delete', `manage/media/${id}`).catch(() => {});
    }
    const key = COLOURS[String(v.color || '').trim().toLowerCase()] || cycle[i % cycle.length];
    const files = [`xe_${key}_1.jpg`, `xe_${key}_2.jpg`].filter((f) => fs.existsSync(path.join(DIR, f)));
    if (!files.length) continue;
    const photos = [];
    for (const f of files) photos.push(await upload(f));
    await call('patch', `manage/vehicles/${v.id}`, { photos });
    console.log(`${v.plateNo}: ${key}`);
  }

  const today = new Date();
  for (const [file, caption, order] of hasCompany ? [] : ACTIVITY) {
    if (!fs.existsSync(path.join(DIR, file))) continue;
    const url = await upload(file);
    const d = new Date(today.getTime() - order * 4 * 86400000).toISOString().slice(0, 10);
    await call('post', 'manage/company-photos', { url, caption, takenOn: d, sortOrder: order });
    console.log(`photo: ${caption}`);
  }
  console.log('Done.');
  return mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e.message);
  await mongoose.disconnect();
  process.exit(1);
});
