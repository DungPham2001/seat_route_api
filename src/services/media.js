/**
 * Pictures (vehicle photos, company activity photos) kept in the database, because Vercel has no disk.
 * The app shrinks a picture before sending it (about 1600 px, JPEG): one picture is at most 3 MB.
 * Reading is public by id (`GET /v1/media/:id`, cacheable forever): ids are random UUIDs.
 */
const config = require('../config');
const { Media } = require('../models');
const tenant = require('../lib/tenant');
const { AppError, notFound, invalid } = require('../lib/errors');
const { uuid, iso } = require('../lib/util');

const MAX = 3 * 1024 * 1024;
const TYPES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
  'image/png': (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP',
};

const urlOf = (id) => `${config.publicBaseUrl}/v1/media/${id}`;

/** POST /manage/media { data: base64, mime } -> 201 { id, url, mime, size } */
async function upload(auth, body) {
  const mime = String(body?.mime || 'image/jpeg').toLowerCase();
  const raw = String(body?.data || '').replace(/^data:[^,]*,/, '');
  if (!raw) throw invalid([{ field: 'data', code: 'required' }]);
  if (!TYPES[mime]) throw invalid([{ field: 'mime', code: 'invalid_enum' }]);
  const data = Buffer.from(raw, 'base64');
  if (!data.length) throw invalid([{ field: 'data', code: 'invalid_format' }]);
  if (data.length > MAX) throw new AppError(413, 'file_too_large', { maxBytes: MAX });
  if (!TYPES[mime](data)) throw invalid([{ field: 'data', code: 'invalid_format' }]);
  const doc = await Media.create({ _id: uuid(), mime, size: data.length, data, createdBy: auth.accountId });
  return { id: doc._id, url: urlOf(doc._id), mime, size: data.length, createdAt: iso(doc.createdAt) };
}

/** GET /media/:id: the bytes, whatever operator owns them. */
async function read(id) {
  const m = await tenant.unscoped(() => Media.findById(String(id)).lean().exec());
  if (!m) throw notFound();
  return m;
}

/** DELETE /manage/media/:id */
async function remove(_auth, id) {
  const r = await Media.deleteOne({ _id: String(id) });
  if (!r.deletedCount) throw notFound();
}

module.exports = { upload, read, remove, urlOf };
