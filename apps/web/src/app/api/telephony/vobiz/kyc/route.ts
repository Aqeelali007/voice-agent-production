import { kycWebhook } from "@/server/telephony/numbers";

/** Vobiz's KYC events for a workspace's sub-account; signed with our parent account's token, not the session cookie. */
export const POST = (request: Request) => kycWebhook(request);
