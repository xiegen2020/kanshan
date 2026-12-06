export interface LlmResolved {
  apiKey: string | null;
  model: string;
  source: 'env' | 'config' | 'none';
}

interface LlmCfg {
  llm?: { apiKey?: string; model?: string };
}

/**
 * 本账号 2026-12-06 实测可用的对话模型（其余多为 ModelNotOpen）。
 * 换成自己账号的模型时改 config.llm.model，别改代码。
 */
export const DEFAULT_MODEL = 'doubao-seed-2-0-lite-260428';

/** 优先级：env > config；模型同理。没有 Key 就回 none，让上层退回 fake。 */
export function resolveLlm(env: Record<string, string | undefined>, cfg: LlmCfg): LlmResolved {
  const envKey = env.ARK_API_KEY?.trim();
  const cfgKey = cfg.llm?.apiKey?.trim();
  const apiKey = envKey || cfgKey || null;
  const model = (env.ARK_MODEL ?? cfg.llm?.model)?.trim() || DEFAULT_MODEL;
  const source = envKey ? 'env' : cfgKey ? 'config' : 'none';
  return { apiKey, model, source };
}
