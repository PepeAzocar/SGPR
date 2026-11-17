"""Convierte un .xlsx a JSON {hoja: [filas]} usando solo la biblioteca estándar (sin dependencias externas).

Uso: py -I xlsx_a_json.py <archivo.xlsx> <salida.json>
Los valores se leen tal cual (texto compartido o en línea); no se reinterpretan fechas ni números.
"""
import sys, zipfile, re, json, hashlib, xml.etree.ElementTree as ET

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}


def col2n(c):
    n = 0
    for ch in c:
        n = n * 26 + ord(ch) - 64
    return n - 1


def read(path):
    z = zipfile.ZipFile(path)
    ss = []
    if 'xl/sharedStrings.xml' in z.namelist():
        for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si', NS):
            ss.append(''.join(t.text or '' for t in si.iter('{%s}t' % NS['m'])))
    wb = ET.fromstring(z.read('xl/workbook.xml'))
    rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
    rmap = {r.get('Id'): r.get('Target') for r in rels}
    out = {}
    for s in wb.find('m:sheets', NS):
        t = rmap[s.get('{%s}id' % NS['r'])].lstrip('/')
        t = t if t.startswith('xl/') else 'xl/' + t
        rows = []
        for row in ET.fromstring(z.read(t)).iter('{%s}row' % NS['m']):
            vals = {}
            for c in row.findall('m:c', NS):
                ref = re.match(r'([A-Z]+)', c.get('r')).group(1)
                ty, v = c.get('t'), c.find('m:v', NS)
                if ty == 's':
                    val = ss[int(v.text)]
                elif ty == 'inlineStr':
                    val = ''.join(x.text or '' for x in c.iter('{%s}t' % NS['m']))
                else:
                    val = v.text if v is not None else None
                vals[col2n(ref)] = val
            if vals:
                rows.append([vals.get(i) for i in range(max(vals) + 1)])
        out[s.get('name')] = rows
    return out


if __name__ == '__main__':
    src, dst = sys.argv[1], sys.argv[2]
    data = read(src)
    data['__fuente__'] = {'archivo': src.replace('\\', '/').split('/')[-1],
                          'sha256': hashlib.sha256(open(src, 'rb').read()).hexdigest()}
    with open(dst, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
