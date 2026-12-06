export type DemoSpeechSource = 'idle' | 'doubao-clip' | 'machine-tts';

const DOUBAO_CLIPS: Array<{ match: RegExp; relPath: string }> = [
  { match: /王小明写了\s*126\s*字|刚替你翻了评论区/, relPath: 'demo/voice-call-intro.mp3' },
  { match: /记好了。第一节加上了医保续缴/, relPath: 'demo/voice-call-draft.mp3' },
  { match: /刚调了知乎热榜和王小明的评论/, relPath: 'demo/voice-call-zhihu.mp3' },
  { match: /宁德时代波动有点大.*喘口气/, relPath: 'demo/voice-call-stock-1.mp3' },
  { match: /跌破\s*245\s*才减半仓/, relPath: 'demo/voice-call-stock-2.mp3' },
];

let activeAudio: HTMLAudioElement | null = null;
let currentSource: DemoSpeechSource = 'idle';
const sourceListeners = new Set<(source: DemoSpeechSource) => void>();

function setSpeechSource(next: DemoSpeechSource): void {
  if (next === currentSource) return;
  currentSource = next;
  for (const fn of sourceListeners) {
    try { fn(next); } catch { /* ignore */ }
  }
}

export function getDemoSpeechSource(): DemoSpeechSource {
  return currentSource;
}

export function subscribeDemoSpeechSource(listener: (source: DemoSpeechSource) => void): () => void {
  sourceListeners.add(listener);
  return () => { sourceListeners.delete(listener); };
}

function resolveSpriteClipUrl(relPath: string): string {
  if (typeof window === 'undefined') return `./pet-sprites/${relPath}`;
  const isCloud = import.meta.env.VITE_CLOUD_WEB === '1';
  if (isCloud) return `/pet-sprites/${relPath}`;
  return window.location.protocol === 'file:' ? `./pet-sprites/${relPath}` : `/pet-sprites/${relPath}`;
}

function findDoubaoClip(text: string): string | null {
  for (const entry of DOUBAO_CLIPS) {
    if (entry.match.test(text)) return resolveSpriteClipUrl(entry.relPath);
  }
  return null;
}

function speakWithBrowserTts(text: string): void {
  try {
    const synthesis = window.speechSynthesis;
    if (!synthesis) return;
    const voices = synthesis.getVoices();
    const voice = voices.find((item) => item.localService && /^zh/i.test(item.lang))
      ?? voices.find((item) => /^zh/i.test(item.lang));
    const utterance = new SpeechSynthesisUtterance(text);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = 'zh-CN';
    }
    utterance.rate = 0.96;
    utterance.onend = () => {
      if (currentSource === 'machine-tts') setSpeechSource('idle');
    };
    utterance.onerror = () => {
      if (currentSource === 'machine-tts') setSpeechSource('idle');
    };
    synthesis.cancel();
    setSpeechSource('machine-tts');
    synthesis.speak(utterance);
  } catch {
    /* Speech synthesis is optional. */
  }
}

export function speakOffline(text: string): void {
  stopOfflineSpeech();
  const clipUrl = findDoubaoClip(text);
  if (clipUrl && typeof Audio !== 'undefined') {
    try {
      const audio = new Audio(clipUrl);
      activeAudio = audio;
      setSpeechSource('doubao-clip');
      audio.onended = () => {
        if (activeAudio === audio) {
          activeAudio = null;
          setSpeechSource('idle');
        }
      };
      audio.onerror = () => {
        if (activeAudio === audio) {
          activeAudio = null;
          speakWithBrowserTts(text);
        }
      };
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (activeAudio === audio) {
            activeAudio = null;
            speakWithBrowserTts(text);
          }
        });
      }
      return;
    } catch {
      activeAudio = null;
    }
  }
  speakWithBrowserTts(text);
}

export function stopOfflineSpeech(): void {
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch { /* ignore */ }
    activeAudio = null;
  }
  try { window.speechSynthesis?.cancel(); } catch { /* Speech synthesis is optional. */ }
  setSpeechSource('idle');
}
