import { describe, expect, it, vi } from 'vitest';
import { createToolPool } from '../../../src/core/tools/pool.js';
import { createSeeImageTool, ImageInbox } from '../../../src/core/tools/vision.js';

const firstImage = 'data:image/png;base64,YQ==';
const otherImage = 'data:image/png;base64,Yg==';

describe('ImageInbox', () => {
  it('keeps the latest ten images in insertion order and clears the inbox', () => {
    const inbox = new ImageInbox();
    expect(inbox.latest()).toBeUndefined();
    const first = inbox.push(firstImage, 'Clipboard');
    const rest = Array.from({ length: 10 }, () => inbox.push(otherImage));
    expect(inbox.get(first.id)).toBeUndefined();
    expect(inbox.list()).toEqual(rest);
    expect(new Set(rest.map((image) => image.id)).size).toBe(10);
    expect(inbox.latest()).toEqual(rest[9]);
    inbox.clear();
    expect(inbox.list()).toEqual([]);
    expect(inbox.latest()).toBeUndefined();
  });
});

describe('see_image', () => {
  it('passes the selected image and question through the tool pool', async () => {
    const inbox = new ImageInbox();
    const first = inbox.push(firstImage, 'Clipboard');
    const latest = inbox.push(otherImage, 'Screenshot');
    const describeImage = vi.fn().mockResolvedValue('A little fox');
    const pool = createToolPool();
    const tool = createSeeImageTool({ vision: { describeImage }, inbox });
    expect(tool.layer).toBe('L0');
    pool.register(tool);

    expect(await pool.invoke('see_image', { image_id: first.id, question: 'Which animal?' })).toEqual({
      ok: true, imageId: first.id, label: 'Clipboard', description: 'A little fox',
    });
    expect(describeImage).toHaveBeenCalledWith({ imageDataUrl: firstImage, question: 'Which animal?' });
    expect(await pool.invoke('see_image', {})).toMatchObject({ imageId: latest.id });
    expect(describeImage).toHaveBeenLastCalledWith({ imageDataUrl: otherImage, question: expect.any(String) });
  });

  it('tells the user how to attach an image when none matches', async () => {
    const inbox = new ImageInbox();
    const describeImage = vi.fn();
    const tool = createSeeImageTool({ inbox, vision: { describeImage } });
    expect(await tool.run({})).toEqual({
      ok: false, error: '当前没有可看的图片，请先拖图、粘贴或确认截屏',
    });
    inbox.push(firstImage);
    expect(await tool.run({ image_id: 'missing' })).toMatchObject({ ok: false });
    expect(describeImage).not.toHaveBeenCalled();
  });

  it('reports offline mode for an image it received', async () => {
    const inbox = new ImageInbox();
    const image = inbox.push(firstImage, 'Drop');
    const result = await createSeeImageTool({ inbox, vision: null }).run({});
    expect(result).toMatchObject({
      ok: true, imageId: image.id, label: 'Drop', description: expect.stringContaining('离线'),
    });
  });
});
