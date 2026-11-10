// Talk page: pick a voice and speed, then Connect. Connect POSTs {body: {voice, speed}} to the runner's /start,
// which keeps it for the session and hands it to bot() as runner_args.body when the WebRTC offer arrives; the
// bot validates it and builds its TTS from it (voice/bot.py tts_for_call). The runner's bare /api/offer would
// drop it: it ignores the transport's camelCase requestData.
import { PipecatClient } from "https://esm.sh/@pipecat-ai/client-js@1.16.0";
import { SmallWebRTCTransport } from "https://esm.sh/@pipecat-ai/small-webrtc-transport@1.11.2?deps=@pipecat-ai/client-js@1.16.0";

const $ = (id) => document.getElementById(id);
const voiceSelect = $("voice");
const speed = $("speed");
const connectButton = $("connect");
let voices = [];
let client = null;

function say(message, isError = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", isError);
}

function selectedVoice() {
  return voices[Number(voiceSelect.value)];
}

function showSpeed() {
  $("speed-value").textContent = `${Number(speed.value).toFixed(2)}×`;
}

// The slider follows the selected voice's vendor: its range, or disabled if that vendor has no speed control.
function fitSpeedToVoice() {
  const range = selectedVoice().speed_range;
  speed.disabled = !range || client !== null;
  if (range) {
    [speed.min, speed.max] = range;
    speed.value = Math.min(Math.max(Number(speed.value), range[0]), range[1]);
  }
  $("speed-hint").textContent = range
    ? `${range[0]}× to ${range[1]}×. Voice and speed apply when you connect.`
    : "This voice's speed can't be changed.";
  showSpeed();
}

function renderVoices(data) {
  voices = data.voices;
  const groups = new Map();
  voices.forEach((voice, index) => {
    if (!groups.has(voice.group)) {
      const optgroup = document.createElement("optgroup");
      optgroup.label = voice.group;
      groups.set(voice.group, optgroup);
    }
    const option = new Option(voice.label, String(index));
    option.selected = voice.provider === data.default.voice.provider && voice.voice_id === data.default.voice.voice_id;
    groups.get(voice.group).append(option);
  });
  voiceSelect.replaceChildren(...groups.values());
  speed.value = data.default.speed;
  $("agent").textContent = `${data.agent} · ${voices.length} voices`;
  voiceSelect.disabled = false;
  connectButton.disabled = false;
  fitSpeedToVoice();
}

async function loadVoices() {
  $("retry").hidden = true;
  say("Loading voices…");
  try {
    const response = await fetch("/api/voices");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    renderVoices(await response.json());
    say("Pick a voice and speed, then connect.");
  } catch (error) {
    say(`Could not load voices (${error.message}). Is the bot server running?`, true);
    $("retry").hidden = false;
  }
}

function addLine(who, text) {
  const transcript = $("transcript");
  const last = transcript.lastElementChild;
  if (last?.dataset.who === who) {
    last.querySelector(".text").textContent += ` ${text}`;
    return;
  }
  const item = document.createElement("li");
  item.dataset.who = who;
  item.innerHTML = '<span class="who"></span><span class="text"></span>';
  item.querySelector(".who").textContent = who;
  item.querySelector(".text").textContent = text;
  transcript.append(item);
}

// The bot sends each turn's stage times in ms after the caller stopped speaking (voice/metrics.py).
function showLatency(ms) {
  const s = (value) => (value / 1000).toFixed(2);
  $("latency").textContent =
    `Last reply ${s(ms.audio_out)} s after you stopped · STT ${s(ms.stt_final)} · ` +
    `LLM ${s(ms.llm_first_token - ms.stt_final)} · TTS ${s(ms.tts_first_byte - ms.llm_first_token)} · ` +
    `playback ${s(ms.audio_out - ms.tts_first_byte)}`;
}

function setCallUi(inCall) {
  voiceSelect.disabled = inCall;
  connectButton.textContent = inCall ? "Disconnect" : "Connect";
  connectButton.classList.toggle("primary", !inCall);
  fitSpeedToVoice();
}

async function connect() {
  const voice = selectedVoice();
  client = new PipecatClient({
    transport: new SmallWebRTCTransport(),
    enableMic: true,
    enableCam: false,
    callbacks: {
      onBotReady: () => say(`Connected · ${voice.label} at ${Number(speed.value).toFixed(2)}×. Start talking.`),
      onDisconnected: () => {
        client = null;
        setCallUi(false);
        say("Disconnected.");
      },
      onTrackStarted: (track, participant) => {
        if (track.kind === "audio" && !participant?.local) $("bot-audio").srcObject = new MediaStream([track]);
      },
      onUserInput: (data) => data.final && addLine("You", data.text),
      // Each spoken sentence arrives once as "new", then as word-by-word progress we don't need here.
      onBotOutput: (data) => (data.spoken_status ?? "new") === "new" && addLine("Agent", data.text),
      onServerMessage: (data) => data?.latency && showLatency(data.latency),
      onError: (message) => say(`Error: ${message.data?.message ?? "see the bot log"}`, true),
    },
  });
  $("latency").textContent = "";
  setCallUi(true);
  say("Connecting…");
  try {
    await client.startBotAndConnect({
      endpoint: "/start",
      requestData: {
        body: { voice: { provider: voice.provider, voice_id: voice.voice_id }, speed: Number(speed.value) },
      },
    });
  } catch (error) {
    const blocked = error?.name === "NotAllowedError";
    say(blocked ? "Microphone access is blocked. Allow it for this page and connect again."
      : `Could not connect: ${error?.message ?? error}`, true);
    await client?.disconnect().catch(() => {});
    client = null;
    setCallUi(false);
  }
}

connectButton.addEventListener("click", () => (client ? client.disconnect() : connect()));
voiceSelect.addEventListener("change", fitSpeedToVoice);
speed.addEventListener("input", showSpeed);
$("retry").addEventListener("click", loadVoices);
loadVoices();
