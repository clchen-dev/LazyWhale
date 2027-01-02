#!/usr/bin/env python3
"""
Draws LazyWhale's built-in pet (app/pets/lazywhale/) as SVG frames, and writes its pet.json. Run it after changing the
drawing: python3 scripts/pets.py. A pet of your own needs none of this: any SVG, PNG, WebP or GIF frames and a
pet.json do (docs/PETS.md).

It is the whale of the logo, smooth line art (class Whale). Motion (breathing, hops, sway), shadows and the little marks
around a pet (thinking dots, "z", "!") are drawn by the page, not here: the frames only draw the character
(app/web/src/components/Pet.tsx).
"""
import json, os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'app', 'pets')

# ---------- LazyWhale (id lazywhale): the whale of LazyWhale's own logo ----------
# Smooth shapes instead of pixels, in the logo's own coordinates and colors (app/web/public/icon.png, 512x512), so the pet
# and the logo are the same animal. Asleep, it is the logo.

WH = {'body': '#6c81d0', 'lo': '#5669b9', 'hi': '#bdcaf7', 'belly': '#fef3ed', 'crease': '#d2bfd5', 'blush': '#feb3a1', 'mark': '#f58a78',
      'line': '#281c55', 'mouth': '#7a2f4f', 'tongue': '#f58a92', 'spout': '#8fd0f5'}
WH_BOX = (10, 42, 504, 378)  # what a frame shows of the logo's square, with room above for the spout

class Whale:
    BODY = ('M47 316 C38 268 58 222 96 188 C130 157 168 143 206 143 C252 143 290 160 318 192 C340 218 346 242 366 258 C384 272 404 270 414 254 '
            'L454 252 C464 286 460 318 440 342 C420 366 388 384 350 389 C290 393 190 393 140 388 C100 384 56 366 47 316 Z')
    TAIL = ('M414 262 C419 254 420 246 418 238 C394 246 366 240 355 220 C345 202 346 180 356 172 C368 164 398 170 420 192 C424 172 444 152 462 151 '
            'C482 153 490 186 485 208 C481 224 472 234 456 238 C455 246 456 254 458 264 C446 276 426 276 414 262 Z')
    BELLY = ('M92 336 C116 312 160 296 206 296 C250 296 284 312 314 330 C352 352 400 356 448 334 C432 366 390 386 350 392 '
             'C290 396 190 396 140 391 C112 388 92 366 92 336 Z')
    FLIPPER = 'M36 352 C40 334 58 325 76 328 C100 332 120 352 122 370 C122 380 114 384 102 384 C82 385 62 384 48 379 C36 375 33 364 36 352 Z'

    def __init__(self, face, pose=None):
        self.eyes, self.mouth, self.pose = face.get('eyes', 'open'), face.get('mouth', 'smile'), pose

    def eye(self, x, y):
        """One eye around (x, y), tilted like the logo's face."""
        ink, st = WH['line'], self.eyes
        line = f'fill="none" stroke="{ink}" stroke-width="7" stroke-linecap="round"'
        if st == 'closed':
            g = f'<path d="M-21 5 C-14 -7 10 -9 21 2" {line}/>'  # the logo's sleeping eye
        elif st == 'happy':
            g = f'<path d="M-17 7 C-10 -13 10 -13 17 7" {line}/>'
        elif st == 'blink':
            g = f'<path d="M-15 1 C-6 5 6 5 15 1" {line}/>'
        else:
            rx, ry = (15, 19) if st == 'wide' else (13, 17)
            dy = -6 if st == 'up' else 0
            g = (f'<ellipse cx="0" cy="{dy}" rx="{rx}" ry="{ry}" fill="{ink}"/><circle cx="4" cy="{dy - 7}" r="5.5" fill="#fff"/>'
                 f'<circle cx="-4" cy="{dy + 7}" r="2.6" fill="#fff" opacity=".8"/>')
        return f'<g transform="translate({x} {y}) rotate(-14)">{g}</g>'

    def lips(self):
        ink, st = WH['line'], self.mouth
        line = f'fill="none" stroke="{ink}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"'
        if st == 'open':
            g = (f'<path d="M-13 -5 C-4 -1 6 -1 14 -5 C15 12 8 19 0 19 C-9 19 -14 11 -13 -5 Z" fill="{WH["mouth"]}" stroke="{ink}" stroke-width="5" stroke-linejoin="round"/>'
                 f'<ellipse cx="0" cy="12" rx="7" ry="4" fill="{WH["tongue"]}"/>')
        elif st == 'o':
            g = f'<ellipse cx="0" cy="3" rx="6" ry="7.5" fill="{WH["mouth"]}" stroke="{ink}" stroke-width="5"/>'
        elif st == 'yawn':
            g = (f'<ellipse cx="0" cy="5" rx="13" ry="16" fill="{WH["mouth"]}" stroke="{ink}" stroke-width="5"/>'
                 f'<ellipse cx="0" cy="13" rx="7.5" ry="5" fill="{WH["tongue"]}"/>')
        elif st == 'flat':
            g = f'<path d="M-8 1 C-3 3 3 3 8 1" {line}/>'
        else:
            g = f'<path d="M-10 -3 C-8 6 8 6 10 -3" {line}/>'
        return f'<g transform="translate(152 284) rotate(-14)">{g}</g>'

    def cheek(self, x, y, rx, ry):
        marks = ''.join(f'<path d="M{dx + 2.5} -5 L{dx - 2.5} 5" stroke="{WH["mark"]}" stroke-width="3" stroke-linecap="round"/>' for dx in (-5, 5))
        return f'<g transform="translate({x} {y}) rotate(-10)"><ellipse rx="{rx}" ry="{ry}" fill="{WH["blush"]}"/>{marks}</g>'

    def svg(self):
        ink = WH['line']
        up = ' transform="translate(0 -14)"' if self.pose == 'hop' else ''
        tail = ' transform="rotate(9 434 262)"' if self.pose == 'flick' else ''
        fin = ' transform="translate(-4 -12) rotate(24 118 372)"' if self.pose == 'wave' else ''
        x, y, w, h = WH_BOX
        out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x} {y} {w} {h}" width="480" height="360">',
               f'<defs><clipPath id="b"><path d="{self.BODY}"/></clipPath><clipPath id="t"><path d="{self.TAIL}"/></clipPath>'
               f'<clipPath id="y"><path d="{self.BELLY}"/></clipPath><clipPath id="f"><path d="{self.FLIPPER}"/></clipPath></defs>', f'<g{up}>']
        if self.pose == 'spout':
            out.append(f'<g fill="none" stroke="{WH["spout"]}" stroke-width="10" stroke-linecap="round"><path d="M206 132 C206 118 206 112 206 104"/>'
                       '<path d="M206 106 C202 92 186 88 176 98"/><path d="M206 106 C210 92 226 88 236 98"/></g>')
        # the outline goes under every fill, so body and tail read as one shape
        out.append(f'<g fill="{ink}" stroke="{ink}" stroke-width="13" stroke-linejoin="round"><path d="{self.BODY}"/><path d="{self.TAIL}"{tail}/></g>')
        out.append(f'<g{tail}><path d="{self.TAIL}" fill="{WH["body"]}"/><g clip-path="url(#t)"><path d="M340 206 C370 226 398 226 420 214 C440 222 470 214 492 190 L492 246 L340 256 Z" fill="{WH["lo"]}"/>'
                   f'<path d="M412 212 C424 220 432 236 428 262 L466 266 L462 214 Z" fill="{WH["body"]}"/></g>'
                   f'<ellipse cx="374" cy="186" rx="8" ry="4.5" transform="rotate(24 374 186)" fill="{WH["hi"]}"/>'
                   f'<ellipse cx="451" cy="177" rx="11" ry="5" transform="rotate(-42 451 177)" fill="{WH["hi"]}"/></g>')
        out.append(f'<path d="{self.BODY}" fill="{WH["body"]}"/>')
        out.append(f'<g clip-path="url(#b)"><path d="M290 316 C350 344 420 322 462 270 L466 400 L290 400 Z" fill="{WH["lo"]}"/>'
                   f'<path d="{self.BELLY}" fill="{WH["belly"]}" stroke="{ink}" stroke-width="6"/>'
                   f'<g clip-path="url(#y)" fill="none" stroke="{WH["crease"]}" stroke-width="5" stroke-linecap="round">'
                   '<path d="M112 322 C124 352 144 376 172 392"/><path d="M148 304 C162 342 192 374 232 392"/><path d="M196 298 C214 336 250 370 298 392"/>'
                   '<path d="M246 304 C268 338 308 366 350 386"/><path d="M296 326 C318 346 354 362 388 370"/></g></g>')
        out.append(f'<ellipse cx="127" cy="186" rx="25" ry="14" transform="rotate(-34 127 186)" fill="{WH["hi"]}"/>'
                   f'<circle cx="154" cy="187" r="5.5" fill="{WH["hi"]}"/><ellipse cx="390" cy="284" rx="8" ry="5" fill="{WH["hi"]}"/>')
        out.append(self.cheek(221, 274, 19, 13) + self.cheek(74, 311, 15, 11))
        out.append(self.eye(193, 256) + self.eye(95, 283) + self.lips())
        out.append(f'<g{fin}><path d="{self.FLIPPER}" fill="{WH["body"]}" stroke="{ink}" stroke-width="7"/>'
                   f'<g clip-path="url(#f)"><path d="M30 362 C60 374 96 374 126 358 L126 390 L30 390 Z" fill="{WH["lo"]}"/></g>'
                   f'<path d="{self.FLIPPER}" fill="none" stroke="{ink}" stroke-width="7"/><ellipse cx="60" cy="341" rx="10" ry="5" transform="rotate(-18 60 341)" fill="{WH["hi"]}"/></g>')
        out.append('</g></svg>')
        return '\n'.join(out) + '\n'


# ---------- frames per state, and what it says ----------

# (face, pose) per frame. Motion and marks (dots, z, !) come from the page.
STATES = {
    'idle':      {'fps': 1, 'motion': 'breathe', 'frames': [({'eyes': 'open'}, None)]},
    'listening': {'fps': 3, 'motion': 'lean', 'frames': [({'eyes': 'wide', 'mouth': 'o'}, None), ({'eyes': 'wide', 'mouth': 'o'}, 'hop')]},
    'thinking':  {'fps': 2, 'motion': 'sway', 'frames': [({'eyes': 'up', 'mouth': 'flat'}, None), ({'eyes': 'up', 'mouth': 'flat'}, None)]},
    'talking':   {'fps': 6, 'motion': 'bob', 'frames': [({'eyes': 'open', 'mouth': 'open'}, 'spout'), ({'eyes': 'open', 'mouth': 'smile'}, None)]},
    'needs-you': {'fps': 3, 'motion': 'hop', 'frames': [({'eyes': 'wide', 'mouth': 'open'}, 'wave'), ({'eyes': 'wide', 'mouth': 'o'}, None)]},
    'sleeping':  {'fps': 1, 'motion': 'breathe-slow', 'frames': [({'eyes': 'closed', 'mouth': 'flat'}, None)]},
    'happy':     {'fps': 4, 'motion': 'hop', 'frames': [({'eyes': 'happy', 'mouth': 'open'}, 'hop'), ({'eyes': 'happy', 'mouth': 'smile'}, None)]},
}
# Small idle gestures, played now and then on top of idle.
GESTURES = {
    'blink':  {'fps': 8, 'frames': [({'eyes': 'blink'}, None), ({'eyes': 'closed'}, None), ({'eyes': 'blink'}, None)]},
    'glance': {'fps': 3, 'frames': [({'eyes': 'up'}, None), ({'eyes': 'up'}, None), ({'eyes': 'open'}, None)]},
    'flick':  {'fps': 6, 'frames': [({'eyes': 'open'}, 'flick'), ({'eyes': 'open'}, None), ({'eyes': 'open'}, 'flick')]},
    'yawn':   {'fps': 2, 'frames': [({'eyes': 'blink', 'mouth': 'o'}, None), ({'eyes': 'closed', 'mouth': 'yawn'}, None), ({'eyes': 'closed', 'mouth': 'yawn'}, None), ({'eyes': 'blink', 'mouth': 'flat'}, None)]},
}

SAY_EN = {
    'greet-morning': ['Morning! Coffee first, then the board?', 'Good morning. I kept watch overnight.'],
    'greet-afternoon': ['Afternoon! Anything I can take off your plate?'],
    'greet-evening': ['Evening. Want a quick look at what is left?', 'Still here? I will keep an eye on things.'],
    'greet-night': ['It is late. I can hold the rest until morning.'],
    'idle': ['All quiet. I am watching Slack, GitHub and Jira for you.', 'Nothing waits on you right now.', 'Click me if you want something done.'],
    'needs-you': ['Something needs your call.', 'A card is waiting for you.', 'Psst, there is a decision for you.'],
    'needs-you-long': ['That card is still waiting…', 'Someone is still waiting on your answer.'],
    'thinking': ['Let me think…', 'Working on it.'],
    'answered': ['Done. Here is what I found.', 'I have an answer for you.'],
    'poke': ['Hey!', 'That tickles.', 'I am awake, I am awake.'],
    'wake': ['Oh! I was just resting my eyes.'],
}
SAY_ZH = {
    'greet-morning': ['早！先来杯咖啡，再看一下看板？', '早上好，昨晚我一直盯着呢。'],
    'greet-afternoon': ['下午好！有什么可以交给我？'],
    'greet-evening': ['晚上好，要不要看看还剩什么？', '还在忙？我帮你盯着。'],
    'greet-night': ['很晚了，剩下的我先帮你记着，明早再说。'],
    'idle': ['一切安静，我在帮你盯 Slack、GitHub 和 Jira。', '现在没有等你的事。', '想让我做什么，点我就行。'],
    'needs-you': ['有件事等你拍板。', '有张卡片在等你。', '嘿，有个决定要你来做。'],
    'needs-you-long': ['那张卡片还在等你哦……', '还有人在等你回复。'],
    'thinking': ['让我想想……', '正在忙呢。'],
    'answered': ['好了，这是我找到的。', '有答案了。'],
    'poke': ['哎！', '好痒。', '醒着呢醒着呢。'],
    'wake': ['哦！我刚闭目养神了一下。'],
}

# The built-in looks, in the order Settings lists them (pet.json "order"). Settings store the id.
PETS = {
    'lazywhale': {'draw': Whale, 'names': {'en': 'LazyWhale', 'zh': '懒鲸'}, 'accent': WH['body'], 'size': [136, 102], 'pixelated': False,
                  'description': {'en': 'The whale from the LazyWhale logo. It dozes whenever it can, and wakes when something needs you.', 'zh': 'LazyWhale 图标上的那条鲸。能睡就睡，有事需要你时会醒来。'},
                  'gestures': ['blink', 'glance', 'flick', 'yawn'],
                  'say': {'en': {'poke': ['Five more minutes…', 'I was resting, not sleeping.']}, 'zh': {'poke': ['再睡五分钟……', '没睡，就是歇一会儿。']}}},
}


def write():
    for order, (pid, p) in enumerate(PETS.items(), 1):
        d = os.path.join(ROOT, pid)
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(os.path.join(d, f))
        def frames(prefix, spec):
            names = []
            for i, (face, pose) in enumerate(spec['frames']):
                name = f'{prefix}-{i + 1}.svg'
                with open(os.path.join(d, name), 'w') as fh:
                    fh.write(p['draw'](face, pose).svg())
                names.append(name)
            return names
        states = {s: {'frames': frames(s, spec), 'fps': spec['fps'], 'motion': spec['motion']} for s, spec in STATES.items()}
        gestures = {g: {'frames': frames(g, GESTURES[g]), 'fps': GESTURES[g]['fps']} for g in p['gestures']}
        say = {lang: {**base, **p['say'].get(lang, {})} for lang, base in (('en', SAY_EN), ('zh', SAY_ZH))}
        manifest = {'schema': 'lazywhale.pet', 'version': 1, 'id': pid, 'order': order, 'name': p['names']['en'], 'names': p['names'],
                    'description': p['description']['en'], 'descriptions': p['description'],
                    'size': p['size'], 'pixelated': p['pixelated'], 'accent': p['accent'], 'anchor': [0.5, 0.92],
                    'states': states, 'gestures': gestures, 'say': say}
        with open(os.path.join(d, 'pet.json'), 'w') as fh:
            json.dump(manifest, fh, indent=2, ensure_ascii=False)
            fh.write('\n')
        print(pid, sum(len(s['frames']) for s in states.values()) + sum(len(g['frames']) for g in gestures.values()), 'frames')


if __name__ == '__main__':
    write()
