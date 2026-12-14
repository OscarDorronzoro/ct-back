import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import {
  describe, it, expect, vi, beforeEach, afterEach,
} from 'vitest';

// The folders are read when the module loads: each test imports it again over a fresh temp folder
let root: string;
let imageService: typeof import('./image.service').default;

const cowsDir = () => path.join(root, 'cows');
const orphanLog = () => path.join(root, 'logs', 'orphan-images.log');
const VALID_NAME = '1760000000000_0f8fad5b-d9cb-469f-a165-70867728950e.webp';

const touchImage = async (name: string) => fs.writeFile(path.join(cowsDir(), name), 'x');
const exists = async (file: string) => fs.access(file).then(() => true, () => false);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cow-images-'));
  await fs.mkdir(path.join(root, 'cows'));
  await fs.mkdir(path.join(root, 'logs'));
  vi.stubEnv('IMAGE_ROOT', root);
  vi.resetModules();
  imageService = (await import('./image.service')).default;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

describe('saveCowImage', () => {
  it('stores a webp of at most 800 px, keeping the proportions', async () => {
    const buffer = await sharp({
      create: {
        width: 1600, height: 1200, channels: 3, background: '#7a5',
      },
    }).jpeg().toBuffer();

    const url = await imageService.saveCowImage({ buffer });

    expect(url).toMatch(/^\/images\/cows\/\d+_[0-9a-f-]+\.webp$/);
    const stored = await sharp(path.join(cowsDir(), path.basename(url))).metadata();
    expect(stored).toMatchObject({ format: 'webp', width: 800, height: 600 });
  });

  it('does not enlarge a small image', async () => {
    const buffer = await sharp({
      create: {
        width: 300, height: 200, channels: 3, background: '#000',
      },
    }).png().toBuffer();

    const url = await imageService.saveCowImage({ buffer });

    const stored = await sharp(path.join(cowsDir(), path.basename(url))).metadata();
    expect(stored).toMatchObject({ width: 300, height: 200 });
  });

  it('rejects what is not an image', async () => {
    await expect(imageService.saveCowImage({ buffer: Buffer.from('not an image') })).rejects.toThrow();
  });
});

describe('deleteCowImage', () => {
  it('deletes the image of the url', async () => {
    await touchImage(VALID_NAME);

    await imageService.deleteCowImage(`/images/cows/${VALID_NAME}`);

    expect(await exists(path.join(cowsDir(), VALID_NAME))).toBe(false);
  });

  it('accepts an image that is already gone', async () => {
    await expect(imageService.deleteCowImage(`/images/cows/${VALID_NAME}`)).resolves.toBeUndefined();
  });

  it.each([
    ['no url', undefined],
    ['another folder', `/images/other/${VALID_NAME}`],
    ['a path out of the folder', '/images/cows/../../etc/passwd'],
    ['a name it did not make', '/images/cows/photo.webp'],
    ['another format', '/images/cows/1760000000000_0f8fad5b.png'],
  ])('refuses %s', async (_, url) => {
    await expect(imageService.deleteCowImage(url)).rejects.toMatchObject({
      code: 'INVALID_IMAGE', httpStatus: 400,
    });
  });
});

describe('orphan images', () => {
  it('writes one line per image it could not unlink from its cow', async () => {
    await imageService.registerOrphanImage(`/images/cows/${VALID_NAME}`, 7, new Error('db down'));

    const [line] = (await fs.readFile(orphanLog(), 'utf8')).trim().split('\n');
    expect(JSON.parse(line)).toMatchObject({
      imageUrl: `/images/cows/${VALID_NAME}`, cowId: 7, error: 'db down',
    });
  });

  it('does nothing without a log', async () => {
    await imageService.processOrphanImages();

    expect(await exists(orphanLog())).toBe(false);
  });

  it('deletes the orphans and keeps only the lines it could not handle', async () => {
    await touchImage(VALID_NAME);
    await imageService.registerOrphanImage(`/images/cows/${VALID_NAME}`, 7, new Error('x'));
    await imageService.registerOrphanImage('/images/cows/bad-name.webp', 8, new Error('x'));
    await fs.appendFile(orphanLog(), 'not json\n');

    await imageService.processOrphanImages();

    expect(await exists(path.join(cowsDir(), VALID_NAME))).toBe(false);
    const left = (await fs.readFile(orphanLog(), 'utf8')).trim().split('\n');
    expect(left).toHaveLength(2);
    expect(JSON.parse(left[0]).cowId).toBe(8);
    expect(left[1]).toBe('not json');
    expect(await exists(`${orphanLog()}.tmp`)).toBe(false);
  });

  it('empties the log when every orphan is gone', async () => {
    await imageService.registerOrphanImage(`/images/cows/${VALID_NAME}`, 7, new Error('x'));

    await imageService.processOrphanImages();

    expect(await fs.readFile(orphanLog(), 'utf8')).toBe('');
  });
});
