#!/usr/bin/env python3
"""Move the flat downloads of boku-sync on Bokuwiese (downloads-folder mode without sub-folders) into the sync root.
In that mode a file "2026W/ABCD1234 Example course/Bokuwiese/Prüfungsfragen.pdf" arrives in the browser's download
folder as "2026W - ABCD1234 Example course - Bokuwiese - Prüfungsfragen.pdf".
Usage: python3 scripts/unflatten.py <downloads dir> <sync root> [--execute]
Without --execute only the plan is printed. Files are matched via the downloaded sync state ("_sync - bokuwiese.json",
exact paths), unmatched ones via the known course folders. Nothing is overwritten: a name clash with identical size
goes to <sync root>/_sync/duplicates/. The downloaded _CHANGES.md is merged into the one of the sync root."""
import json, os, shutil, sys

args = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(args) != 2: sys.exit(__doc__)
src, dst = args
execute = '--execute' in sys.argv
STATE, CHANGES = '_sync - bokuwiese.json', '_CHANGES.md'
flat = lambda p: p.replace('/', ' - ')
in_src = lambda name: os.path.join(src, name)

if not os.path.exists(in_src(STATE)): sys.exit(f'{STATE} not found in {src} (it is downloaded at the end of a run that changed something)')
m = json.load(open(in_src(STATE), encoding='utf-8'))
flat_to_path, folders, meta = {}, [], [(in_src(STATE), os.path.join(dst, '_sync', 'bokuwiese.json'))]
for r in m['catalogs'].values():
    for f in list(r.get('files', {}).values()) + list(r.get('pdf', {}).values()):
        if f.get('path'): flat_to_path[flat(f['path'])] = f['path']
    folders += [c['folder'] for c in r.get('courses', {}).values() if c.get('folder')]
    if r.get('folder'): flat_to_path[flat(r['folder'] + '/_INDEX.md')] = r['folder'] + '/_INDEX.md'
for f in m.get('forums', {}).values():
    if f.get('path'): flat_to_path[flat(f['path'])] = f['path']
folders.sort(key=len, reverse=True)  # longest first: a course folder can be a prefix of another's

def resolve(name):
    if name in flat_to_path: return flat_to_path[name], 'state'
    for folder in folders:
        prefix = flat(folder) + ' - '
        if name.startswith(prefix):
            rest = name[len(prefix):]
            return folder + '/' + (('Lernhilfen/' + rest[len('Lernhilfen - '):]) if rest.startswith('Lernhilfen - ') else rest), 'course folder'
    return None, None

plan, dup, clash = [], [], []
for name in sorted(os.listdir(src)):
    path, how = resolve(name)
    if not path: continue
    target = os.path.join(dst, path)
    if os.path.exists(target):
        if os.path.getsize(target) == os.path.getsize(in_src(name)): dup.append((in_src(name), os.path.join(dst, '_sync', 'duplicates', name)))
        else: clash.append((name, path))
        continue
    plan.append((in_src(name), target, how))

print(f"sync state: {len(flat_to_path)} paths | to move: {len(plan)} (via state: {sum(1 for p in plan if p[2] == 'state')}, via course folder: {sum(1 for p in plan if p[2] == 'course folder')}) | identical duplicates: {len(dup)} | size clashes: {len(clash)} | change log to merge: {'yes' if os.path.exists(in_src(CHANGES)) else 'no'}")
for n, p in clash: print('  CLASH (different size, left in place)', n, '->', p)
for s, t, how in plan:
    if how != 'state': print('  via course folder:', os.path.basename(s), '->', os.path.relpath(t, dst))
if not execute:
    print('dry run – add --execute to move'); sys.exit(0)

for s, t in [(s, t) for s, t, _ in plan] + dup + meta:
    os.makedirs(os.path.dirname(t), exist_ok=True); shutil.move(s, t)
if os.path.exists(in_src(CHANGES)):
    new_head, *new_blocks = open(in_src(CHANGES), encoding='utf-8').read().split('\n## ')
    target = os.path.join(dst, CHANGES)
    old_head, *old_blocks = (open(target, encoding='utf-8').read() if os.path.exists(target) else new_head).split('\n## ')
    with open(target, 'w', encoding='utf-8') as fh: fh.write(old_head.rstrip() + '\n\n' + '\n'.join('## ' + b.strip() + '\n' for b in new_blocks + old_blocks))
    os.remove(in_src(CHANGES))
print(f"moved {len(plan)} files, {len(dup)} duplicates parked in _sync/duplicates/, sync state updated, change log merged")
