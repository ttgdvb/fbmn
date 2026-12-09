import {getBulkPosts,postBulkPosts,bulkError} from '../../../lib/bulk-posts';
export const dynamic='force-dynamic';
export async function GET(r:Request){try{return await getBulkPosts(r);}catch(e){return bulkError(e);}}
export async function POST(r:Request){try{return await postBulkPosts(r);}catch(e){return bulkError(e);}}
