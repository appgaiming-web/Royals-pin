const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, {recursive:true});
const seed = {users:[], sessions:[], games:[
  {id:'gold', name:'Golden Treasure', enabled:true, symbols:['👑','💎','🪙','🔔','⭐']},
  {id:'pharaoh', name:'Pharaoh Spin', enabled:true, symbols:['𓀀','🐫','🏺','☀️','💠']},
  {id:'fruits', name:'Lucky Fruits', enabled:true, symbols:['🍒','🍋','🍉','🍇','🍊']}
], activity:[]};
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE,'utf8')); } catch { db = seed; save(); }
function save(){ fs.writeFileSync(DB_FILE, JSON.stringify(db,null,2)); }
function id(){ return crypto.randomBytes(16).toString('hex'); }
function hash(p,s){ return crypto.scryptSync(p,s,64).toString('hex'); }
function safeUser(u){ return {id:u.id,email:u.email,coins:u.coins,createdAt:u.createdAt,isAdmin:!!u.isAdmin,history:u.history||[],lastBonus:u.lastBonus||null}; }
function log(action, detail){ db.activity.unshift({id:id(),action,detail,at:new Date().toISOString()}); db.activity=db.activity.slice(0,300); }
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && !db.users.some(u=>u.isAdmin)) {
  const salt=id(); db.users.push({id:id(),email:process.env.ADMIN_EMAIL.toLowerCase(),salt,password:hash(process.env.ADMIN_PASSWORD,salt),coins:5000,isAdmin:true,createdAt:new Date().toISOString(),history:[]}); save();
}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'};
function send(res,status,obj){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
function cookieToken(req){const c=req.headers.cookie||'';const m=c.match(/rp_session=([a-f0-9]+)/);return m&&m[1];}
function current(req){const token=cookieToken(req);const s=db.sessions.find(x=>x.token===token&&x.expires>Date.now());return s&&db.users.find(u=>u.id===s.userId);}
function body(req){return new Promise((resolve,reject)=>{let d='';req.on('data',c=>{d+=c;if(d.length>1e6)reject(new Error('Too large'));});req.on('end',()=>{try{resolve(JSON.parse(d||'{}'));}catch{reject(new Error('Invalid JSON'));}});});}
function auth(req,res){const u=current(req);if(!u){send(res,401,{error:'Please sign in'});return null;}return u;}
function admin(req,res){const u=auth(req,res);if(!u)return null;if(!u.isAdmin){send(res,403,{error:'Admin only'});return null;}return u;}
function cookie(res,token){res.setHeader('Set-Cookie',`rp_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${process.env.NODE_ENV==='production'?'; Secure':''}`);}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET' && url.pathname.startsWith('/api/')){
    if(url.pathname==='/api/me'){const u=current(req);return send(res,200,{user:u?safeUser(u):null,games:db.games.map(({symbols,...g})=>g)});}
    if(url.pathname==='/api/leaderboard')return send(res,200,{users:db.users.filter(u=>!u.isAdmin).sort((a,b)=>b.coins-a.coins).slice(0,20).map(u=>({email:u.email.replace(/^(.).+(@.*)$/,'$1***$2'),coins:u.coins}))});
    if(url.pathname==='/api/admin/summary'){const u=admin(req,res);if(!u)return;return send(res,200,{users:db.users.map(safeUser),games:db.games,activity:db.activity.slice(0,100)});}
  }
  if(req.method==='POST' && url.pathname.startsWith('/api/')){
    let b;try{b=await body(req);}catch(e){return send(res,400,{error:e.message});}
    if(url.pathname==='/api/register'){
      const email=String(b.email||'').trim().toLowerCase(), password=String(b.password||'');
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<8)return send(res,400,{error:'Enter a valid email and password (8+ characters).'});
      if(db.users.some(u=>u.email===email))return send(res,409,{error:'Account already exists.'});
      const salt=id(),u={id:id(),email,salt,password:hash(password,salt),coins:1000,isAdmin:false,createdAt:new Date().toISOString(),history:[]};
      db.users.push(u);log('New account',email);const token=id();db.sessions.push({token,userId:u.id,expires:Date.now()+2592000000});save();cookie(res,token);return send(res,201,{user:safeUser(u)});
    }
    if(url.pathname==='/api/login'){
      const email=String(b.email||'').trim().toLowerCase(),u=db.users.find(x=>x.email===email);
      if(!u||hash(String(b.password||''),u.salt)!==u.password)return send(res,401,{error:'Email or password is incorrect.'});
      const token=id();db.sessions.push({token,userId:u.id,expires:Date.now()+2592000000});save();cookie(res,token);return send(res,200,{user:safeUser(u)});
    }
    if(url.pathname==='/api/logout'){const t=cookieToken(req);db.sessions=db.sessions.filter(s=>s.token!==t);save();res.setHeader('Set-Cookie','rp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return send(res,200,{ok:true});}
    if(url.pathname==='/api/bonus'){
      const u=auth(req,res);if(!u)return;const today=new Date().toISOString().slice(0,10);if(u.lastBonus===today)return send(res,409,{error:'Daily bonus already collected.'});
      u.coins+=100;u.lastBonus=today;log('Daily bonus',u.email+' +100');save();return send(res,200,{user:safeUser(u)});
    }
    if(url.pathname==='/api/spin'){
      const u=auth(req,res);if(!u)return;const game=db.games.find(g=>g.id===b.gameId&&g.enabled);if(!game)return send(res,400,{error:'Game unavailable.'});
      const cost=10;if(u.coins<cost)return send(res,400,{error:'Not enough coins.'});
      const cryptoInt=max=>crypto.randomInt(0,max);
      const symbols=Array.from({length:3},()=>game.symbols[cryptoInt(game.symbols.length)]);
      let win=0;if(symbols.every(x=>x===symbols[0]))win=100;else if(symbols[0]===symbols[1]||symbols[1]===symbols[2]||symbols[0]===symbols[2])win=20;
      u.coins=u.coins-cost+win;const round={id:id(),game:game.name,symbols,cost,win,at:new Date().toISOString()};u.history=[round,...(u.history||[])].slice(0,100);log('Spin',u.email+' / '+game.name+' / '+(win?'win '+win:'no win'));save();return send(res,200,{user:safeUser(u),round});
    }
    if(url.pathname==='/api/admin/grant'){
      const a=admin(req,res);if(!a)return;const target=db.users.find(x=>x.id===b.userId&&!x.isAdmin),amount=Math.floor(Number(b.amount));if(!target||!Number.isFinite(amount)||amount<1||amount>100000)return send(res,400,{error:'Invalid user or amount.'});
      target.coins+=amount;log('Admin coin grant',a.email+' gave '+amount+' to '+target.email+' — '+String(b.reason||'No reason').slice(0,120));save();return send(res,200,{user:safeUser(target)});
    }
    if(url.pathname==='/api/admin/game'){
      const a=admin(req,res);if(!a)return;const g=db.games.find(x=>x.id===b.gameId);if(!g)return send(res,404,{error:'Game not found'});g.enabled=!!b.enabled;log('Game setting',a.email+' set '+g.name+' '+g.enabled);save();return send(res,200,{game:g});
    }
  }
  if(url.pathname.startsWith('/api/'))return send(res,404,{error:'Not found'});
  let p=url.pathname==='/'?'/index.html':url.pathname;const file=path.normalize(path.join(ROOT,'public',p));if(!file.startsWith(path.join(ROOT,'public')))return send(res,403,{error:'Forbidden'});
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found');}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(data);});
});
server.listen(PORT,()=>console.log(`Royals Pin running on http://localhost:${PORT}`));
