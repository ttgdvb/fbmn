import { getBulkPosts, postBulkPosts, bulkError } from '../../../lib/bulk-posts';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET(r: Request) { try { return await getBulkPosts(r); } catch (e) { return bulkError(e); } }
export async function POST(r: Request) { try { return await postBulkPosts(r); } catch (e) { return bulkError(e); } }
