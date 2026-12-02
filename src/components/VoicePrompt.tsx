import { useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';

interface Recognition extends EventTarget {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const browser = window as Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function VoicePrompt({ send }: { send: (text: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const live = useRef<Recognition | null>(null);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [listening, setListening] = useState(false);
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;

  function stop() {
    const recognition = live.current;
    live.current = null;
    if (recognition) {
      recognition.onresult = recognition.onerror = recognition.onend = null;
      recognition.abort();
    }
  }

  useEffect(() => stop, []);

  function listen() {
    if (!Engine || live.current) return;
    const recognition = new Engine();
    live.current = recognition;
    recognition.lang = navigator.language;
    recognition.onresult = event => setText(
      Array.from(event.results, result => result[0].transcript).join(' '),
    );
    recognition.onerror = event => setStatus(`Speech recognition failed (${event.error}).`);
    recognition.onend = () => { live.current = null; setListening(false); };
    try {
      setStatus('');
      recognition.start();
      setListening(true);
    } catch {
      stop();
      setStatus('Speech recognition could not start.');
    }
  }

  return <>
    <button type="button" className="grid min-h-11 min-w-11 place-items-center rounded-lg hover:bg-zinc-900"
      aria-label="Voice prompt" onClick={() => dialog.current?.showModal()}><Mic size={17} /></button>
    <dialog ref={dialog} onClose={() => { stop(); setListening(false); setStatus(''); setText(''); }}
      className="m-auto w-[min(92vw,32rem)] space-y-4 rounded-xl border border-zinc-700 bg-black p-4 text-zinc-100 backdrop:bg-black/80">
      <h2 className="text-lg font-semibold">Voice prompt</h2>
      <p className="text-sm text-zinc-300">{Engine
        ? 'Your browser may send microphone audio to its speech provider. Review the transcription before inserting it.'
        : 'This browser does not offer speech recognition. You can type here or use the terminal keyboard.'}</p>
      <div className="flex flex-wrap gap-2">
        {Engine && <button type="button" className="min-h-11 rounded-lg border border-zinc-700 px-3"
          onClick={() => listening ? live.current?.stop() : listen()}>{listening ? 'Stop listening' : 'Start microphone'}</button>}
        <button type="button" className="min-h-11 rounded-lg border border-zinc-700 px-3" onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
      {status && <p role="status">{status}</p>}
      <label className="block">Prompt preview<textarea className="mt-1 block w-full rounded-lg border border-zinc-700 bg-black p-2"
        value={text} rows={4} onChange={event => setText(event.target.value)} /></label>
      <button type="button" className="min-h-11 rounded-lg border border-zinc-700 px-3 disabled:opacity-40"
        disabled={listening || !text.trim()} onClick={() => {
          const prompt = text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();
          if (prompt) send(prompt);
          dialog.current?.close();
        }}>Insert into terminal</button>
    </dialog>
  </>;
}
