import {config} from 'dotenv';

// Match Vite's local override: existing process variables, then .env.local, then .env.
config({path:'.env.local'});
config({path:'.env'});
