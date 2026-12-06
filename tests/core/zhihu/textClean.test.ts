import { describe, it, expect, vi } from 'vitest';
import {
  replaceZhihuStickers,
  sanitizeZhihuText,
  stripZhihuMarkup,
} from '../../../src/core/zhihu/textClean.js';
import { createZhihuCli } from '../../../src/core/zhihu/cli.js';
import { parsePastedComments } from '../../../src/core/zhihu/comments.js';

describe('Zhihu sticker & markup cleaner', () => {
  it('converts allowlisted bracket stickers case-insensitively and collapses spam runs to max 2', () => {
    expect(replaceZhihuStickers('太真实了[捂脸][飙泪笑][DOGE]')).toBe('太真实了🤦😂🐶');
    expect(replaceZhihuStickers('[大笑][大笑][大笑][大笑]笑死')).toBe('😄😄笑死');
    expect(replaceZhihuStickers('[红心][红心][红心] 谢谢 [红心]')).toBe('❤️❤️ 谢谢 ❤️');
  });

  it('preserves draft citations [c01], numeric refs [1], and structural labels [更新]/[图片]', () => {
    const sample = '读者指出这个问题早有先例 [c01]，另见 [1] 与 [更新] 以及 [图片] 和［注］。';
    expect(replaceZhihuStickers(sample)).toBe(sample);
  });

  it('decodes HTML entities and strips residual tags while preserving paragraph breaks', () => {
    expect(stripZhihuMarkup('<p>第一段&nbsp;A &amp; B</p><p>第二段<br/>&quot;引用&quot;</p>')).toBe(
      '第一段 A & B\n第二段\n"引用"',
    );
    expect(sanitizeZhihuText('<p>写得太好了[赞同][赞同][赞同]</p>', { stripHtml: true })).toBe('写得太好了👍👍');
  });

  it('cleans live CLI responses and pasted comments automatically', async () => {
    const exec = vi.fn().mockResolvedValue(
      JSON.stringify({
        Code: 0,
        Message: 'ok',
        Data: {
          Items: [
            {
              Id: '1',
              AuthorName: '知友A',
              Content: '<p>这个坑我踩过[捂脸][捂脸][捂脸]，后来靠复盘才走出来。</p>',
              LikeCount: 12,
              CreatedAt: 1737998811,
            },
          ],
        },
      }),
    );
    const cli = createZhihuCli({ exec });
    const live = await cli.meComments('https://www.zhihu.com/question/1', 5);
    expect(live[0].text).toBe('这个坑我踩过🤦🤦，后来靠复盘才走出来。');

    const pasted = parsePastedComments('阿明：我当时也这样[飙泪笑][飙泪笑][飙泪笑]，因为没有提前算清成本。');
    expect(pasted[0].text).toBe('我当时也这样😂😂，因为没有提前算清成本。');
  });
});
