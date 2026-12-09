import { getVideoUploads, postVideoUploads, videoError } from '../../../lib/video-uploads';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET(r: Request) { try { return await getVideoUploads(r); } catch (e) { return videoError(e); } }
export async function POST(r: Request) { try { return await postVideoUploads(r); } catch (e) { return videoError(e); } }
