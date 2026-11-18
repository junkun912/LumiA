import { UserManager, WebStorageStateStore } from 'oidc-client-ts';
import { createRemoteJWKSet, jwtVerify } from 'jose';
// Tokens live only in memory. sessionStorage contains only the short-lived OIDC transaction.
class MemoryStorage {
  #items=new Map(); get length(){return this.#items.size;} key(n){return [...this.#items.keys()][n]??null;}
  getItem(k){return this.#items.get(k)??null;} setItem(k,v){this.#items.set(k,v);} removeItem(k){this.#items.delete(k);}
}
let manager,config,profile,accessToken;
const local=url=>['localhost','127.0.0.1'].includes(new URL(url).hostname);
function validate(c){
 if(new URL(c.issuer).origin!==c.issuer)throw new Error('issuerは末尾スラッシュなしのoriginを指定してください。');
 for(const u of [c.issuer,c.redirectUri,c.logoutUri,c.apiUrl])if(!u.startsWith('https://')&&!(c.allowLocalDevelopment&&local(u)&&local(location.href)))throw new Error('HTTPS設定が必要です。');
 if(new URL(c.redirectUri).origin!==location.origin||new URL(c.logoutUri).origin!==location.origin)throw new Error('戻り先設定がサイトと一致しません。');
 if(!c.clientId||!c.scope?.split(' ').includes('openid'))throw new Error('認証設定が不足しています。');
}
export async function initAuth(){
 const r=await fetch('/auth-config.json',{cache:'no-store'});if(!r.ok)throw new Error('認証設定を取得できません。');config=await r.json();validate(config);
 manager=new UserManager({authority:config.issuer,client_id:config.clientId,redirect_uri:config.redirectUri,post_logout_redirect_uri:config.logoutUri,response_type:'code',scope:config.scope,automaticSilentRenew:false,monitorSession:false,loadUserInfo:false,userStore:new WebStorageStateStore({store:new MemoryStorage()}),stateStore:new WebStorageStateStore({store:sessionStorage}),staleStateAgeInSeconds:180});
 manager.events.addAccessTokenExpired(()=>{accessToken=undefined;profile=undefined;window.dispatchEvent(new Event('school-auth-expired'));});
 await manager.clearStaleState();
 if(location.pathname===new URL(config.redirectUri).pathname && (location.search.includes('code=')||location.search.includes('error='))){
  try {
   const user=await manager.signinRedirectCallback();
   const metadata=await manager.metadataService.getMetadata();if(metadata.issuer!==config.issuer)throw new Error('発行者が一致しません。');
   const {payload}=await jwtVerify(user.id_token,createRemoteJWKSet(new URL(metadata.jwks_uri)),{algorithms:['RS256'],issuer:config.issuer,audience:config.clientId,clockTolerance:60,requiredClaims:['sub','exp','iat','nonce']});
   if(!user.state?.expectedNonce||payload.nonce!==user.state.expectedNonce)throw new Error('nonceが一致しません。');
   const response=await fetch(metadata.userinfo_endpoint,{headers:{Authorization:`Bearer ${user.access_token}`},cache:'no-store'});if(!response.ok)throw new Error('利用者情報を取得できません。');
   const claims=await response.json();if(claims.sub!==payload.sub||!Array.isArray(claims.roles))throw new Error('利用者情報が一致しません。');
   accessToken=user.access_token;profile=claims;
  } catch(e){await manager.removeUser();throw e;}
  finally {history.replaceState({},'', '/');}
 }
 return profile;
}
export async function signIn(){const nonce=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');await manager.signinRedirect({nonce,state:{expectedNonce:nonce}});}
export function getCurrentUser(){return profile?structuredClone(profile):null;}
export async function callApi(){if(!accessToken)throw new Error('ログインしてください。');const r=await fetch(config.apiUrl,{headers:{Authorization:`Bearer ${accessToken}`}});if(r.status===401){await signOut();throw new Error('認証期限が切れました。再ログインしてください。');}if(r.status===403)throw new Error('この操作の権限がありません。');if(!r.ok)throw new Error('APIに接続できません。');return r.json();}
export async function signOut({scope='application'}={}){accessToken=undefined;profile=undefined;if(scope==='all')await manager.signoutRedirect();else await manager.removeUser();}
