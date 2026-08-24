const fs=require('fs');
const path=require('path');
const file=path.join(__dirname,'server.js');
let s=fs.readFileSync(file,'utf8');
if(s.includes('/api/admin/request-otp')){console.log('OTP patch already present');process.exit(0);}
const marker=' if(pathname.startsWith("/api/uploads/")&&method==="GET")';
const insert=`\n if(pathname==="/api/admin/request-otp"&&method==="POST"){\n   const b=await readJSONBody(req);\n   const phone=String(b.phone||"").replace(/\\s+/g,"");\n   const master=String(process.env.MASTER_ADMIN_PHONE||"+918208581567").replace(/\\s+/g,"");\n   if(phone!==master)return send(res,403,{error:"Admin OTP is restricted to the registered mobile number."});\n   requireSupabase();\n   const {error}=await supabase.auth.signInWithOtp({phone:master,options:{shouldCreateUser:true}});\n   if(error)return send(res,502,{error:"Could not send OTP",detail:error.message});\n   return send(res,200,{sent:true,message:"OTP sent to the registered admin mobile."});\n }\n if(pathname==="/api/admin/verify-otp"&&method==="POST"){\n   const b=await readJSONBody(req);\n   const phone=String(b.phone||"").replace(/\\s+/g,"");\n   const master=String(process.env.MASTER_ADMIN_PHONE||"+918208581567").replace(/\\s+/g,"");\n   if(phone!==master)return send(res,403,{error:"Admin OTP is restricted to the registered mobile number."});\n   const otp=String(b.otp||"").replace(/\\D/g,"");\n   if(!/^\\d{6}$/.test(otp))return send(res,400,{error:"Enter the 6-digit OTP."});\n   requireSupabase();\n   const {data,error}=await supabase.auth.verifyOtp({phone:master,token:otp,type:"sms"});\n   if(error||!data?.user)return send(res,401,{error:error?.message||"Invalid OTP"});\n   const admin=db.users.find(u=>u.role==="admin");\n   if(!admin)return send(res,500,{error:"Admin account is not configured."});\n   const token=signUserToken(admin.id);\n   return send(res,200,{token,user:{id:admin.id,name:admin.name,role:"admin",companyId:null,companyName:null}});\n }\n`;
if(!s.includes(marker))throw new Error('Patch marker not found');
s=s.replace(marker,insert+marker);
fs.writeFileSync(file,s);
console.log('OTP patch applied');
