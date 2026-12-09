import {getInboxUnread} from '../../../lib/inbox-unread';
import {errorResponse} from '../../../lib/core';
export const dynamic='force-dynamic';
export async function GET(r:Request){try{return await getInboxUnread(r);}catch(error){return errorResponse(error);}}
