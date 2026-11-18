import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {initAuth,signIn,signOut,callApi,getCurrentUser} from './auth.js';
import './style.css';
function App({initial,error}){
 const [user,setUser]=useState(initial),[message,setMessage]=useState(error||''),[api,setApi]=useState(null);
 const run=fn=>async()=>{try{await fn();setUser(getCurrentUser());}catch{setMessage('処理を完了できませんでした。認証設定と接続先を確認してください。');}};
 React.useEffect(()=>{const expire=()=>{setUser(null);setMessage('有効期限が切れました。再ログインしてください。');};window.addEventListener('school-auth-expired',expire);return()=>window.removeEventListener('school-auth-expired',expire);},[]);
 return <main><p className="eyebrow">TSUKOUGI / STUDENT STARTER</p><h1>共通認証の接続サンプル</h1><p>作品は学校の認証窓口へ接続します。パスワードはこの作品では扱いません。</p>{message&&<p role="alert">{message}</p>}{!user?<button onClick={run(signIn)}>学校アカウントでログイン</button>:<><dl>{[['利用者ID',user.sub],['アカウント名',user.preferred_username],['表示名',user.name],['メール',user.email||'未登録'],['ロール',user.roles.join(', ')]].map(([k,v])=><React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl><button onClick={run(async()=>setApi(await callApi()))}>自分のAPIを呼ぶ</button><button onClick={run(()=>signOut())}>この作品からログアウト</button><button onClick={run(()=>signOut({scope:'all'}))}>すべてログアウト</button>{api&&<pre>{JSON.stringify(api,null,2)}</pre>}</>}<p className="note">トークンは表示・保存しません。再読込後はログインボタンから再開できます。</p></main>;
}
initAuth().then(user=>createRoot(document.getElementById('root')).render(<App initial={user}/>)).catch(()=>createRoot(document.getElementById('root')).render(<App error="認証を完了できません。設定を確認して再度ログインしてください。"/>));
