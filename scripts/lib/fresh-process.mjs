// Run a worker script on one JSON job in a fresh Node process and read its
// JSON result. Workers write results to a file, so provider code that logs to
// stdout cannot corrupt them.
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';

export async function inFreshProcess(worker,job,{timeoutMs=180000}={}) {
 const dir=await mkdtemp(join(tmpdir(),'lyrica-worker-'));
 try {
  const jobPath=join(dir,'job.json'),resultPath=join(dir,'result.json');
  await writeFile(jobPath,JSON.stringify(job));
  await new Promise((done,fail)=>execFile(process.execPath,[worker,jobPath,resultPath],{env:process.env,maxBuffer:64<<20,timeout:timeoutMs},
   (error,_stdout,stderr)=>error?fail(Object.assign(error,{message:`${job.mode} worker failed: ${error.message}\n${String(stderr).slice(-2000)}`})):done()));
  return JSON.parse(await readFile(resultPath,'utf8'));
 } finally {await rm(dir,{recursive:true,force:true});}
}
