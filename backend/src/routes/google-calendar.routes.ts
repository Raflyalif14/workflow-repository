import { RequestHandler, Router } from 'express';
import { z } from 'zod';
import { authenticateUser,AuthenticatedRequest } from '../middlewares/auth.middleware';
import { sendError,sendSuccess } from '../utils/response.util';
import { beginGoogleConnection,completeGoogleConnection,connectionStatus,disconnectGoogle,GoogleCalendarError } from '../services/google-calendar.service';
import { GoogleCalendarWorker } from '../services/google-calendar.worker';

type CalendarActor = NonNullable<AuthenticatedRequest['user']>;

export function createGoogleCalendarRouter(auth: RequestHandler = authenticateUser) {
  const router=Router();
  router.use(auth);
  router.use((req:AuthenticatedRequest,res,next)=>{
    res.setHeader('Cache-Control','no-store');
    if(!req.user||!['SA','SALES','HEAD_SA'].includes(req.user.role)){sendError(res,'Not available for this role.',null,403);return;}
    next();
  });
  const actions={
    status:(actor:CalendarActor)=>connectionStatus(actor.userId),
    connect:(actor:CalendarActor)=>beginGoogleConnection(actor.userId,actor.email),
    disconnect:(actor:CalendarActor)=>disconnectGoogle(actor.userId),
    complete:async(actor:CalendarActor,body:unknown)=>{
      const input=z.object({code:z.string().min(1).max(4096),state:z.string().min(32).max(256)}).strict().parse(body);
      const result=await completeGoogleConnection(actor.userId,input.code,input.state);
      void GoogleCalendarWorker.triggerNow(actor.userId);
      return result;
    },
  };
  for(const [name,action] of Object.entries(actions)){
    router[name==='status'?'get':'post']('/'+name,async(req:AuthenticatedRequest,res)=>{
      try{sendSuccess(res,'Google Calendar.',await action(req.user!,req.body));}
      catch(error){const code=error instanceof GoogleCalendarError?error.code:error instanceof z.ZodError?'GOOGLE_INPUT_INVALID':'GOOGLE_UNAVAILABLE';
        sendError(res,'Google Calendar request could not be completed.',{code},error instanceof GoogleCalendarError?Math.min(error.status,503):error instanceof z.ZodError?422:503);}
    });
  }
  return router;
}
export default createGoogleCalendarRouter();
