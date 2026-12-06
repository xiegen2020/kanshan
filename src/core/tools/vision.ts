import { randomUUID } from 'node:crypto';
import type { ToolDef } from './pool.js';

export interface VisionClient {
  describeImage(input: { imageDataUrl: string; question: string }): Promise<string>;
}

export interface InboxImage {
  readonly id: string;
  readonly dataUrl: string;
  readonly label?: string;
}

export class ImageInbox {
  private readonly images: InboxImage[] = [];

  push(dataUrl: string, label?: string): InboxImage {
    const image = { id: randomUUID(), dataUrl, label };
    this.images.push(image);
    if (this.images.length > 10) this.images.shift();
    return image;
  }

  latest(): InboxImage | undefined {
    return this.images.at(-1);
  }

  get(id: string): InboxImage | undefined {
    return this.images.find((image) => image.id === id);
  }

  list(): InboxImage[] {
    return [...this.images];
  }

  clear(): void {
    this.images.length = 0;
  }
}

export function createSeeImageTool(deps: { vision: VisionClient | null; inbox: ImageInbox }): ToolDef {
  return {
    name: 'see_image',
    layer: 'L0',
    description: '查看用户拖入、粘贴或确认截取的图片',
    schema: {
      type: 'object',
      properties: { image_id: { type: 'string' }, question: { type: 'string' } },
    },
    async run(args) {
      const input = args as { image_id?: unknown; question?: unknown } | null;
      const id = input?.image_id;
      const image = typeof id === 'string' ? deps.inbox.get(id) : deps.inbox.latest();
      if (!image) return { ok: false, error: '当前没有可看的图片，请先拖图、粘贴或确认截屏' };

      const question = typeof input?.question === 'string' && input.question.trim()
        ? input.question
        : '请简要描述这张图片。';
      const description = deps.vision
        ? await deps.vision.describeImage({ imageDataUrl: image.dataUrl, question })
        : '已收到图片，离线模式下暂时无法查看图片内容。';
      return { ok: true, imageId: image.id, label: image.label, description };
    },
  };
}
