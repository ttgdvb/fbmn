import { getInboxUnread } from '../../../lib/inbox-unread';
import { errorResponse } from '../../../lib/core';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET(r: Request) { try { return await getInboxUnread(r); } catch (error) { return errorResponse(error); } }
