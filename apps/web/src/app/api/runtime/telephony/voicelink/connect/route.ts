import { connectVoicelink } from "@/server/telephony/voicelink-calls";

/** The voice runtime trades a VoiceLink call's signed ticket for its session token (public: the ticket is the proof). */
export const POST = connectVoicelink;
