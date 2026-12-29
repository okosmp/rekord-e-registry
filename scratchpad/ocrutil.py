CYR = {
  'A':'А','B':'В','E':'Е','K':'К','M':'М','H':'Н','N':'Н','O':'О','P':'Р','C':'С','T':'Т','Y':'У','X':'Х','I':'І',
  'D':'Д','F':'Ф','G':'Г','J':'Л','L':'Л','Q':'О','S':'С','U':'Ц','V':'В','W':'Ш','Z':'З','R':'Р',
}
def canon(s):
    out=[]
    for ch in str(s or '').upper():
        out.append(CYR.get(ch, ch))
    s=''.join(out)
    # keep digits and cyrillic letters
    return ''.join(c for c in s if c.isalnum() and (c.isdigit() or '\u0400'<=c<='\u04ff' or c in 'ІЇЄҐ'))
def lev(a,b):
    if a==b: return 0
    if not a: return len(b)
    if not b: return len(a)
    prev=list(range(len(b)+1))
    for i in range(1,len(a)+1):
        cur=[i]
        for j in range(1,len(b)+1):
            cur.append(min(prev[j]+1, cur[j-1]+1, prev[j-1]+(0 if a[i-1]==b[j-1] else 1)))
        prev=cur
    return prev[len(b)]
