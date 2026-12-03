import { razorpayWebhook } from "@/server/billing/topup";

/** Razorpay's payment events (Dashboard → Webhooks); signed with RAZORPAY_WEBHOOK_SECRET, not the session cookie. */
export const POST = (request: Request) => razorpayWebhook(request);
