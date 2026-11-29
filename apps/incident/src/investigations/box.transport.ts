import {lookup} from 'node:dns';
import {Resolver} from 'node:dns/promises';
import {Agent,setGlobalDispatcher} from 'undici';

// This workstation intermittently fails the official Box hostname lookup. Keep
// native DNS first and TLS hostname verification intact; fallback is child-local.
export function configureBoxTransport():void {
  const resolver=new Resolver({timeout:2000,tries:1});resolver.setServers(['8.8.8.8']);
  setGlobalDispatcher(new Agent({connect:{lookup(hostname,options,callback){
    lookup(hostname,options,(error,address,family)=>{
      if(!error||hostname!=='us-east-1.box.upstash.com'||!['ENOTFOUND','EAI_AGAIN','ESERVFAIL'].includes(error.code??'')){callback(error,address,family);return;}
      void resolver.resolve4(hostname).then(addresses=>{
        if(!addresses[0]){callback(error,'',4);return;}
        if(options.all)callback(null,addresses.map(address=>({address,family:4})));
        else callback(null,addresses[0],4);
      },()=>callback(error,'',4));
    });
  }}}));
}
