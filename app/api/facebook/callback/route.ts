import { callback,callbackError } from '../../../../lib/core';
export const dynamic='force-dynamic';
export async function GET(r:Request){try{return await callback(r);}catch(e){return callbackError(r,e);}}
