// lib/speech.js — dictation for extension pages (batch page).
//
// Unlike the popup, a full extension tab can run speech recognition itself, so
// this doesn't go through a website's content script: the microphone permission
// belongs to BugReporter, and it works whatever tab the user came from.
//
// createDictation({ lang, onText, onState, onError }) → { start, stop, isListening }
//   onText(transcript, isFinal)  whole-session transcript (final + interim words)
//   onState(listening)           true when recording starts, false when it ends
//   onError(message)             a readable reason, already user-facing

function createDictation({ lang = "en-US", onText, onState, onError } = {}) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let listening = false;
  let userStopped = false;
  let carried = "";      // final words from earlier recognizer runs (before auto-restarts)
  let currentFinal = ""; // final words of the run in progress

  // Chrome ends recognition after a few seconds of silence even in continuous
  // mode; these are routine and we simply restart.
  const RECOVERABLE = new Set(["no-speech", "network", "aborted"]);

  const ERRORS = {
    "not-allowed": "Microphone access is blocked for BugReporter. Click the microphone icon in the address bar (or the site settings) to allow it, then try again.",
    "service-not-allowed": "Speech recognition isn't available in this browser profile.",
    "audio-capture": "No microphone found. Check that one is connected and not used by another app.",
    "language-not-supported": "Your voice language isn't supported for dictation. Pick another in Settings → Voice Input.",
  };

  function setListening(on) {
    if (listening === on) return;
    listening = on;
    onState?.(on);
  }

  // Ask once for the microphone, so a refusal shows a clear message instead of
  // a silent recognition error. The stream is closed straight away.
  async function ensureMicPermission() {
    if (!navigator.mediaDevices?.getUserMedia) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  }

  function begin() {
    recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;

    recognition.onstart = () => setListening(true);

    // Rebuilt from the run's full result list every time, rather than adding
    // from resultIndex: the same words can never be counted twice.
    recognition.onresult = (event) => {
      let fin = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) fin += t + " ";
        else interim += t + " "; // keep every interim segment, or fast speech flickers
      }
      currentFinal = fin;
      onText?.(clean(carried + fin + interim), false);
    };

    recognition.onerror = (e) => {
      if (RECOVERABLE.has(e.error) && !userStopped) return; // onend restarts
      userStopped = true;
      onError?.(ERRORS[e.error] || `Dictation stopped: ${e.error}`);
    };

    recognition.onend = () => {
      // This run is over: its final words carry into the next one.
      carried += currentFinal;
      currentFinal = "";
      if (!userStopped) {
        setTimeout(() => {
          if (userStopped) return;
          try { recognition.start(); } catch (e) { finish(); }
        }, 250);
        return;
      }
      finish();
    };

    recognition.start();
  }

  function clean(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  function finish() {
    onText?.(clean(carried + currentFinal), true);
    setListening(false);
  }

  return {
    get isListening() { return listening; },
    async start() {
      if (listening) return;
      if (!SR) { onError?.("Dictation isn't supported in this browser."); return; }
      userStopped = false;
      carried = "";
      currentFinal = "";
      try {
        await ensureMicPermission();
      } catch (e) {
        onError?.(e?.name === "NotFoundError" ? ERRORS["audio-capture"] : ERRORS["not-allowed"]);
        return;
      }
      try { begin(); } catch (e) { onError?.(`Couldn't start dictation: ${e.message}`); }
    },
    stop() {
      userStopped = true;
      if (recognition && listening) recognition.stop();
      else setListening(false);
    },
  };
}
