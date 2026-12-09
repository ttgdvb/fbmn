import { state, mutate, errorResponse } from '../../../lib/core';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(r: Request) { try { return await state(r); } catch (e) { return errorResponse(e); } }
export async function POST(r: Request) { try { return await mutate(r); } catch (e) { return errorResponse(e); } }
