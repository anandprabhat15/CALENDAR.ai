import { useEffect, useRef, useState } from "react";

// The Web Speech API isn't in TypeScript's DOM types yet; this is the small part we use.
interface SpeechResultList {
  length: number;
  [index: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}
type RecognitionConstructor = new () => Recognition;

const SpeechRecognition: RecognitionConstructor | undefined =
  (window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor })
    .SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: RecognitionConstructor }).webkitSpeechRecognition;

/**
 * Voice input with the browser's built-in speech recognition (Chrome and Edge): no server, no
 * API key. `onText` receives the transcript so far, so the text box fills in as you speak.
 */
export function useSpeechInput(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => () => recognition.current?.stop(), []);

  function start() {
    if (!SpeechRecognition || listening) return;
    const r = new SpeechRecognition();
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = false; // stops after a pause, like a voice note
    r.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      onTextRef.current(text);
    };
    r.onerror = (e) => setError(e.error === "not-allowed" ? "Microphone access was blocked." : "Couldn't hear that. Try again.");
    r.onend = () => setListening(false);
    recognition.current = r;
    setError(null);
    setListening(true);
    r.start();
  }

  function stop() {
    recognition.current?.stop();
  }

  return { supported: Boolean(SpeechRecognition), listening, error, start, stop };
}
