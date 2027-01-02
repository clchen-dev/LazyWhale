/*
 * Files pasted into a text box (app/server/src/uploads.ts), on a throwaway data folder: images and any other file, what is saved and under which
 * type, what is refused, which [Image: …] lines count, and that a rewritten message keeps them. No model, no network.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/uploads.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
// claudeJson is called below: it must reach a program that exits at once, never the real claude.
if (process.env.LAZYWHALE_CLAUDE !== '/usr/bin/false') throw new Error('run with LAZYWHALE_CLAUDE=/usr/bin/false');
const u = await import('../../src/uploads.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(64, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1'), Buffer.alloc(64, 4)]);

// The type comes from the bytes: each format gets its own extension, and the file is the user's alone.
const saved = [PNG, JPG, GIF, WEBP].map((b) => u.saveImage(b));
assert.deepEqual(saved.map((s) => s.path.split('.').pop()), ['png', 'jpg', 'gif', 'webp']);
for (const s of saved) {
  assert.ok(s.path.startsWith(join(process.env.LAZYWHALE_DATA, 'uploads') + '/'), s.path);
  assert.ok(existsSync(s.path));
  assert.equal(statSync(s.path).mode & 0o777, 0o600);
  assert.match(s.url, /^api\/uploads\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{12}\.(png|jpg|gif|webp)$/);
}
assert.deepEqual(readFileSync(saved[0]!.path), PNG);
step('PNG, JPEG, GIF and WebP are saved under uploads/<day>/ with the type their bytes say, mode 600');

assert.throws(() => u.saveImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), /PNG, JPEG, GIF|PNG、JPEG、GIF/);
assert.throws(() => u.saveImage(Buffer.from('%PDF-1.7 not an image')), /PNG, JPEG, GIF|PNG、JPEG、GIF/);
assert.throws(() => u.saveImage(Buffer.concat([PNG, Buffer.alloc(u.MAX_IMAGE_BYTES)])), /10 MB/);
step('SVG, PDF and anything over 10 MB are refused');

// Only our own files are served: a name or day that is not ours, or a path that climbs out, is not found.
const [day, name] = saved[0]!.url.split('/').slice(2) as [string, string];
assert.deepEqual(u.imageFile(day, name), { file: saved[0]!.path, type: 'image/png', inline: true });
assert.equal(u.imageFile('..', name), null);
assert.equal(u.imageFile(day, '../../lazywhale.db'), null);
assert.equal(u.imageFile(day, 'aaaaaaaaaaaa.png'), null);
assert.equal(u.imageFile(day, name.replace('.png', '.svg')), null);
step('only saved images are served; other names, other days and ../ are not found');

// Which lines of a message are images LazyWhale gets to see.
const outside = join(process.env.LAZYWHALE_DATA, 'elsewhere.png');
writeFileSync(outside, PNG);
const msg = [
  'look at these',
  `[Image: ${saved[0]!.path}]`,
  `[Image: ${saved[1]!.path}]`,
  `[Image: ${saved[0]!.path}]`,
  `[Image: ${outside}]`,
  `[Image: ${join(process.env.LAZYWHALE_DATA, 'uploads', day, '../../elsewhere.png')}]`,
  `[Image: ${join(process.env.LAZYWHALE_DATA, 'uploads', day, 'ffffffffffff.png')}]`,
].join('\n');
assert.deepEqual(u.imagesIn(msg), [saved[0]!.path, saved[1]!.path]);
step('a message counts its uploaded images once each, in order; other files, ../ and missing files are ignored');

// LazyWhale rewrites a message it passes on; the image lines go with it even if it dropped them.
const lines = `[Image: ${saved[0]!.path}]\n[Image: ${saved[1]!.path}]`;
const asked = `fix the layout shown here\n${lines}`;
assert.equal(u.keepImages(`Fix the layout in the screenshot.\n${lines}`, asked), `Fix the layout in the screenshot.\n${lines}`);
assert.equal(u.keepImages('Fix the layout in the screenshot.', asked), `Fix the layout in the screenshot.\n\n${lines}`);
assert.equal(u.keepImages(`Fix it.\n[Image: ${saved[1]!.path}]`, asked), `Fix it.\n[Image: ${saved[1]!.path}]\n\n[Image: ${saved[0]!.path}]`);
assert.equal(u.keepImages('no images here', 'plain text'), 'no images here');
step('a rewritten message gets back every image line it lost, and only those');

// LazyWhale's call with images writes MBs to claude's stdin. A claude that exits before reading it (a bad flag, a failed
// login) must not take the server down with an EPIPE: the call just fails.
const big = u.saveImage(Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024, 5)]));
const { r: failed, out: none } = await u.claudeJson([], 'look at this', [big.path], {});
assert.notEqual(failed.code, 0);
assert.equal(none, null);
step('a claude that exits before reading a large image fails the call, not the process');

// Any file, not only images.
const log = u.saveFile(Buffer.from('2026-11-19 ERROR boom\n'), 'fp server (prod).log');
assert.equal(log.kind, 'file');
assert.match(log.path, /\/[0-9a-f]{12}-fp_server_prod_\.log$/, 'its own name is kept, made safe');
assert.equal(readFileSync(log.path, 'utf8'), '2026-11-19 ERROR boom\n');
assert.equal(statSync(log.path).mode & 0o777, 0o600);
const [lday, lname] = log.url.split('/').slice(-2) as [string, string];
assert.deepEqual(u.imageFile(lday, lname), { file: log.path, type: 'text/plain; charset=utf-8', inline: true }, 'a log is shown as plain text');
const html = u.saveFile(Buffer.from('<script>alert(1)</script>'), 'x.html');
assert.equal(u.imageFile(...(html.url.split('/').slice(-2) as [string, string]))?.inline, false, 'an HTML file is a download, never a page on LazyWhale');
assert.equal(u.saveFile(PNG, 'shot.png').kind, 'image', 'an image picked as a file is still an image');
assert.equal(u.safeName('../../etc/passwd'), 'passwd');
assert.equal(u.safeName('报告 final.pdf'), 'final.pdf', 'letters outside a-z drop out; the extension stays');
assert.equal(u.safeName(''), 'file');
assert.equal(u.imageFile(lday, '../x'), null);
assert.throws(() => u.saveFile(Buffer.alloc(u.MAX_FILE_BYTES + 1, 1), 'big.bin'), /50 MB/);
assert.deepEqual(u.filesIn(`see\n[File: ${log.path}]\n[File: /etc/passwd]`), [log.path], 'only files in the upload folder count');
assert.equal(u.keepImages('rewritten', `x\n[File: ${log.path}]`), `rewritten\n\n[File: ${log.path}]`, 'a rewritten message keeps its files');
step('any file uploads with its own name; HTML is a download; paths are checked');

console.log('\nall upload checks passed');
