import { connect,errorResponse } from '../../../../lib/core';
export const dynamic='force-dynamic';
export async function GET(r:Request){try{return await connect(r);}catch(e){return errorResponse(e);}}
