# re-inserts tools/design/design-system.css into index.html (replacing the previous copy)
t=open('index.html',encoding='utf-8').read()
e='/* ===== END SIDE MISSION DESIGN SYSTEM ===== */'
a=t.index('/* ===== SIDE MISSION DESIGN SYSTEM'); b=t.index(e)+len(e)
t=t[:a]+open('tools/design/design-system.css',encoding='utf-8').read().strip()+t[b:]
open('index.html','w',encoding='utf-8').write(t)
