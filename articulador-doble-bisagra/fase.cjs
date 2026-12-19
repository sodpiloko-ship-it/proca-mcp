const patch=txt=>require('child_process').execFileSync(process.env.APPDATA+'/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',['--codex-run-as-apply-patch',txt],{stdio:'inherit'});
module.exports=(path,changes)=>{
 const lines=require('fs').readFileSync(path,'utf8').split(/\r?\n/);
 const body=Object.entries(changes).map(([key,value])=>{const [start,end=start]=key.split('-').map(Number),old=lines.slice(start-1,end).join('\n'),next=typeof value==='function'?value(old):value; if(next===old)throw Error(key);return '@@\n-'+old.replaceAll('\n','\n-')+'\n+'+next.replaceAll('\n','\n+')}).join('\n');
 patch('*** Begin Patch\n*** Update File: '+path+'\n'+body+'\n*** End Patch');
};
module.exports.add=(path,body)=>patch('*** Begin Patch\n*** Add File: '+path+'\n+'+body.replaceAll('\n','\n+')+'\n*** End Patch');
