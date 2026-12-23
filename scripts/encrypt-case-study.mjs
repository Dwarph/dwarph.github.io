#!/usr/bin/env node
/**
 * Encrypts a private case study so it can live in this public repo.
 *
 *   CASE_STUDY_PASSWORD='…' node scripts/encrypt-case-study.mjs <key>
 *
 * Reads   private/casestudies/<key>/<key>.md plus the media it references as ./file.png
 * Writes  data/casestudies/locked/<key>/ (AES-256-GCM, key from PBKDF2-SHA-256)
 *
 * private/ is gitignored. Anyone can download the output and guess offline, so
 * the password has to be long and random. js/caseStudyLock.js is the reader.
 */
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ITERATIONS = 600000;
const MIN_PASSWORD_LENGTH = 16;
const TYPES = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm'
};

function fail(message) {
    console.error(message);
    process.exit(1);
}

const key = process.argv[2] || '';
const password = process.env.CASE_STUDY_PASSWORD || '';
if (!/^[a-z0-9-]+$/.test(key)) fail('Usage: CASE_STUDY_PASSWORD=… node scripts/encrypt-case-study.mjs <key>');
if (password.length < MIN_PASSWORD_LENGTH) fail(`CASE_STUDY_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(root, 'private', 'casestudies', key);
const outDir = join(root, 'data', 'casestudies', 'locked', key);
const sourceFile = join(sourceDir, `${key}.md`);
if (!existsSync(sourceFile)) fail(`Not found: ${sourceFile}`);

const source = readFileSync(sourceFile, 'utf8');
const openNotes = (source.match(/\[CONFIRM\]/g) || []).length;
// Author notes stay in the private file.
const markdown = source.replace(/[ \t]*<!--[\s\S]*?-->/g, '').trim();

const salt = randomBytes(16);
const aesKey = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');

// Output layout: 12-byte IV, ciphertext, 16-byte tag (what WebCrypto expects).
function encrypt(data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
    return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

const refs = new Set();
for (const m of markdown.matchAll(/(?:\]\(|(?:src|href|poster)=")(\.\/[^)"\s]+)/g)) refs.add(m[1]);

const media = {};
const missing = [];
const outputs = [];
for (const ref of refs) {
    const file = resolve(sourceDir, decodeURIComponent(ref));
    if (!file.startsWith(sourceDir + sep)) fail(`Media must sit inside ${sourceDir}: ${ref}`);
    const type = TYPES[extname(file).toLowerCase()];
    if (!type) fail(`Unsupported media type: ${ref}`);
    if (!existsSync(file)) {
        missing.push(ref);
        continue;
    }
    // Random names, so filenames don't give the content away.
    const name = `${randomBytes(8).toString('hex')}.enc`;
    outputs.push([name, encrypt(readFileSync(file))]);
    media[ref] = { file: name, type };
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
for (const [name, data] of outputs) writeFileSync(join(outDir, name), data);
writeFileSync(join(outDir, 'index.json'), JSON.stringify({
    v: 1,
    iterations: ITERATIONS,
    salt: salt.toString('base64'),
    content: encrypt(Buffer.from(JSON.stringify({ markdown, media }), 'utf8')).toString('base64')
}) + '\n');

console.log(`Encrypted ${key}: text and ${outputs.length} media file(s).`);
if (missing.length) console.warn(`Missing, left out of the page: ${missing.join(', ')}`);
if (openNotes) console.warn(`${openNotes} [CONFIRM] note(s) still open in the source.`);
