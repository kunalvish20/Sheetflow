import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(({mode})=>{const env=loadEnv(mode,process.cwd(),'');return {plugins:[react()],server:{host:'0.0.0.0',port:5173,proxy:Object.fromEntries(['/api','/meet'].map(p=>[p,`http://127.0.0.1:${env.PORT||8787}`]))},build:{rollupOptions:{output:{manualChunks:{react:['react','react-dom'],supabase:['@supabase/supabase-js']}}}}};});
