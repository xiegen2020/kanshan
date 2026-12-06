import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface HotTopicBrief {
  title: string;
  why: string;
  consensus: string;
  gap: string;
  angles: string[];
}

const DEFAULT_FIXTURE = join(process.cwd(), 'fixtures', 'hot.json');

/** 热榜带话：出门带回一条，不做面板（03 文档） */
export async function hotTopics(fixturePath: string = DEFAULT_FIXTURE): Promise<HotTopicBrief> {
  const raw = await readFile(fixturePath, 'utf8');
  const list = JSON.parse(raw) as HotTopicBrief[];
  if (!list.length) throw new Error('no hot topic available');
  return list[0];
}
