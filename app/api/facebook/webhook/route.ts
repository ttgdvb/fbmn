import { webhookGET, webhookPOST } from '../../../../lib/messenger-webhook';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(r: Request) { try { return await webhookGET(r); } catch { return new Response('Unavailable', { status: 503 }); } }
export async function POST(r: Request) { try { return await webhookPOST(r); } catch { return new Response('Unavailable', { status: 503 }); } }
