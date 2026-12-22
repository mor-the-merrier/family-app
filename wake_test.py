import asyncio, json, os, subprocess, sys
from vosk import Model, KaldiRecognizer
os.makedirs('a', exist_ok=True)
clips = {}
def wav(name, src):
    out = f'a/{name}.wav'
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',src,'-af','adelay=700|700,apad=pad_dur=1.6','-ar','16000','-ac','1',out], check=True)
    clips[name] = out
def attempt(f):
    try: f()
    except Exception as e: print('skip', str(e)[:120])
GOOD = {'koalot':'היי קואלות','koalot2':'היי, קואלות!','koala':'היי קואלה','nuni':'היי נוני'}
BAD = {'b1':'היי מה שלומך היום, הכול בסדר אצלך?','b2':'שמעתי קולות מהחדר של הילדים','b3':'היי, קוראים לי דנה ואני גרה לא רחוק','b4':'היא קוראת לו כל הזמן והוא לא עונה','b5':'היי קום כבר, אנחנו מאחרים לגן','b6':'הילדים אוהבים קואלות ופנדות','b7':'היי נועה, את באה איתנו הערב לקולנוע?','b8':'בוא נראה כמה זה עולה ואז נחליט אם לקנות','b9':'היי, כולה עשר דקות ואני שם','b10':'אמא, איפה הכדור שלי? הוא היה פה אתמול בלילה'}
import edge_tts
async def edge(text, voice, rate, path): await edge_tts.Communicate(text, voice, rate=rate).save(path)
def eng(name, text, voice, rate): 
    p=f'a/{name}.mp3'; asyncio.run(edge(text,voice,rate,p)); wav(name,p)
for k,t in {**GOOD,**BAD}.items():
    for v in ('he-IL-HilaNeural','he-IL-AvriNeural'):
        for r in (('+0%','-20%','+20%') if k in GOOD else ('+0%',)):
            attempt(lambda: eng(f'{k}_{v[6:10]}{r[:-1]}', t, v, r))
from gtts import gTTS
def g(k,t): p=f'a/g{k}.mp3'; gTTS(t,lang='iw').save(p); wav(f'{k}_gtts',p)
for k,t in {**GOOD,**BAD}.items(): attempt(lambda: g(k,t))
# the same clips farther away and with noise
for n in list(clips):
    if n.split('_')[0] in GOOD:
        o=f'a/{n}_far.wav'
        subprocess.run(['ffmpeg','-y','-loglevel','error','-i',clips[n],'-f','lavfi','-i','anoisesrc=color=pink:amplitude=0.012:r=16000','-filter_complex','[0]volume=0.25,aecho=0.8:0.5:45:0.35[a];[a][1]amix=inputs=2:duration=first:normalize=0','-ar','16000','-ac','1',o],check=True); clips[n+'_far']=o
model = Model('vosk-model-small-en-us-0.15')
def run(path, grammar):
    r = KaldiRecognizer(model,16000,json.dumps(grammar+['[unk]'])) if grammar else KaldiRecognizer(model,16000)
    r.SetWords(True); d=open(path,'rb').read()[44:]; out=[]
    for i in range(0,len(d),6400):
        if r.AcceptWaveform(d[i:i+6400]): out.append(json.loads(r.Result()))
    out.append(json.loads(r.FinalResult())); return [o for o in out if o.get('text')]
print('FREE'); 
for n in clips:
    if n.split('_')[0] in GOOD and 'far' not in n: print(' ',n,'|',' / '.join(o['text'] for o in run(clips[n],None)))
CAND=['hey koala','hey koalas','hey co a lot','hey go a lot','hey koala lot','hey call a lot','hey koala what','hey walk a lot','hey quote','hey cola lot','hey new knee','hey computer']
print('EACH ALONE: hits koalot / koala / nuni / false alarms')
def hit(path, phrases):
    for o in run(path, phrases):
        for p in phrases:
            if p in o['text'] and min([w['conf'] for w in o['result'] if w['word'] in p.split()] or [1])>=.6: return p
def score(ph):
    s={}
    for n,p in clips.items():
        k=n.split('_')[0]; k='koalot' if k.startswith('koalot') else k if k in GOOD else 'bad'
        a=s.setdefault(k,[0,0]); a[1]+=1; a[0]+=bool(hit(p,ph))
    return s
for c in CAND: s=score([c]); print(' ',c,'|',' '.join(f'{k}:{a}/{b}' for k,(a,b) in s.items()))
for combo in (['hey koala','hey koala lot','hey co a lot'],['hey koala','hey co a lot','hey go a lot'],['hey koala','hey koalas','hey koala lot','hey co a lot','hey go a lot','hey call a lot']):
    s=score(combo); print('COMBO',combo,' '.join(f'{k}:{a}/{b}' for k,(a,b) in s.items()))
    print('   false:',[n for n in clips if n[0]=='b' and hit(clips[n],combo)],'missed:',[n for n in clips if n.startswith('koalot') and not hit(clips[n],combo)])
