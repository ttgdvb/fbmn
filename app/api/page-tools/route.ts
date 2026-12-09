import { getPageTools, postPageTools, pageToolsError } from '../../../lib/page-tools';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET(r: Request) { try { return await getPageTools(r); } catch (e) { return pageToolsError(e); } }
export async function POST(r: Request) { try { return await postPageTools(r); } catch (e) { return pageToolsError(e); } }
