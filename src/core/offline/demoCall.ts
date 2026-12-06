import type { FullDraftDTO } from '../../shared/apiTypes.js';
import { buildDemoDrafts } from './demoWorkspace.js';

export const DEMO_CALL_DRAFT_ID = 'draft-offline-demo-1';
export const DEMO_CALL_DRAFT_SAVED = '记好了。第一节加上了医保续缴、可动用的存款和六个月止损线。刘看山把王小明的原话留在 [c3]，这节已经存到草稿台。';

export const DEMO_CALL_SCRIPT = [
  { delay: 600, role: 'assistant', text: '喂，刘看山刚替你翻了评论区。王小明写了 126 字，问你当年辞职时是怎么和家里商量的。' },
  { delay: 4800, role: 'user', text: '帮我把这段写进草稿第一节吧。先说我把能动用的存款、医保续缴和六个月止损线摊给父母看。' },
  { delay: 8200, role: 'assistant', text: DEMO_CALL_DRAFT_SAVED },
] as const;

export function updateDemoCallDraft(previous?: FullDraftDTO): FullDraftDTO {
  const draft = previous ?? buildDemoDrafts()[0];
  const note = '通话补记：我把可动用的存款、医保续缴日和六个月止损线写在同一张纸上，先接住了王小明问的「家里到底怎么同意的」[c3]。';
  const first = draft.sections[0];
  if (!first || draft.markdown.includes(note)) return draft;
  return {
    ...draft,
    sections: [{ ...first, content: first.content + '\n\n' + note, citations: [...new Set([...first.citations, 'c3'])] }, ...draft.sections.slice(1)],
    markdown: draft.markdown.replace(first.content, first.content + '\n\n' + note),
  };
}
