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
GOOD = {'koala':'היי קואלה','koala2':'היי, קואלה!','koala3':'היי קואלה, התחלתי להניק'}
NEG = '''היי מה שלומך היום, הכול בסדר אצלך?
שמעתי קולות מהחדר של הילדים
היי, קוראים לי דנה ואני גרה לא רחוק
היא קוראת לו כל הזמן והוא לא עונה
היי קום כבר, אנחנו מאחרים לגן
ראינו בגן החיות קואלה אחת ישנה
היי נועה, את באה איתנו הערב לקולנוע?
בוא נראה כמה זה עולה ואז נחליט אם לקנות
היי, כולה עשר דקות ואני שם
אמא, איפה הכדור שלי? הוא היה פה אתמול בלילה
היי, קולה או מים?
הכלה הייתה יפה וגם החתן
היי כלה, מזל טוב!
אני צריכה לקנות חלב, לחם וביצים
היי איתי, בוא לאכול ארוחת ערב
תקרא לה שתבוא, היא כאן למעלה
היא קמה בלילה שלוש פעמים
היי קוקה, תרדי מהספה
הוא אוכל את הכול לבד
היי, קיבלת את ההודעה שלי?
היי, הכול לא בסדר היום
אז אמרתי לו שלום והוא הלך הביתה
היי גולה, איך היה בעבודה?
בואי נלך לגן השעשועים אחרי הצהריים'''.split('\n')
BAD = {f'b{i}':t for i,t in enumerate(NEG)}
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
def hit(path, phrases):
    for o in run(path, phrases):
        for p in phrases:
            if p in o['text'] and min([w['conf'] for w in o['result'] if w['word'] in p.split()] or [1])>=.6: return p
def score(ph):
    s={}
    for n,p in clips.items():
        k=n.split('_')[0]; k='good' if k in GOOD else 'bad'
        a=s.setdefault(k,[0,0]); a[1]+=1; a[0]+=bool(hit(p,ph))
    return s
import itertools
A=['hey koala','hey co ala','hey go ala','hey cool ala','hey koala lot','hey co a lot','hey go allah','hey cool allah']
D=['hey','hey cola','hey call','hey cool','hey come','hey call her','hey go','hey ko','koala','cola','hey koalas','hey bride','hey gala','hey guala','hey color','hey caller','hey who','hey all']
def show(tag,phr,decoy):
    global hit0
    good=[n for n in clips if n[0]=='k']; bad=[n for n in clips if n[0]=='b']
    def h(n):
        for o in run(clips[n],phr+decoy):
            for p in phr:
                if (' '+p+' ') in (' '+o['text']+' '):
                    c=min([w['conf'] for w in o['result'] if w['word'] in p.split()] or [1])
                    if c>=.6: return p
    g=[n for n in good if h(n)]; f=[n for n in bad if h(n)]
    print(f"{tag} good {len(g)}/{len(good)} bad {len(f)}/{len(bad)} false={sorted(set(x.split('_')[0] for x in f))} missed={[n for n in good if n not in g][:8]} | {phr} + {decoy}")
for p in A: show('one',[p],[])
P2=['hey koala','hey cool allah']
for d in ([],['hey'],['hey cola'],['hey cola','hey call','hey cool'],['hey','cola','koala'],['hey cola','hey call her','hey gala','hey caller','hey color'],D): show('dec',['hey koala'],d); 
for d in ([],['hey cola','hey call her','hey gala','hey caller','hey color'],D): show('two',P2,d)
