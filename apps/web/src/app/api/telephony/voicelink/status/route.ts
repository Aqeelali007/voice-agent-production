import { endVoicelinkCall } from "@/server/telephony/voicelink-calls";

/** VoiceLink reports that a call ended (the webhook_url the inbound route, or add_lead, gave it). */
export const POST = endVoicelinkCall;
