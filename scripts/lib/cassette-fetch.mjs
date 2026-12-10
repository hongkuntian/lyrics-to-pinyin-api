// The node-fetch module api/ code sees under provider-hooks.mjs. Without an
// active traffic controller it is node-fetch itself.
import nodeFetch from 'node-fetch';
export {AbortError,Blob,FetchError,File,FormData,Headers,Request,Response,blobFrom,blobFromSync,fileFrom,fileFromSync,isRedirect} from 'node-fetch';

export const TRAFFIC=Symbol.for('lyrica.providerTraffic');

export default function fetch(url,init={}) {
 const traffic=globalThis[TRAFFIC];
 return traffic?traffic.fetch(url,init,nodeFetch):nodeFetch(url,init);
}
