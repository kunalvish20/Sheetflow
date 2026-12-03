import app,{startBackgroundJobs} from './index.js';

startBackgroundJobs();
app.listen(Number(process.env.PORT)||8787,'0.0.0.0',()=>console.log('Sheetflow API listening on '+(process.env.PORT||8787)));
