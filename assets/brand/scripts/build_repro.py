import re, os

SVG = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'svg')

def paths(name):
    s = open(os.path.join(SVG, name), encoding='utf-8').read()
    return re.findall(r'<path d="([^"]+)"\s*/>', s)

dark = paths('_src/dark.svg')
orange = paths('_src/orange.svg')
print('dark paths', len(dark), 'orange paths', len(orange))

W, H = 492.0, 545.0
GT = 'translate(0.000000,545.000000) scale(0.100000,-0.100000)'

def group(ps, fill):
    inner = '\n'.join(f'  <path d="{d}"/>' for d in ps)
    return f'<g transform="{GT}" fill="{fill}" stroke="none" fill-rule="nonzero">\n{inner}\n</g>'

def assemble(bg, dark_fill, orange_fill, out, extra=''):
    body = group(dark, dark_fill) + '\n' + group(orange, orange_fill)
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="512" height="512" role="img" aria-label="Novel Forge mark">
<rect width="{W}" height="{H}" fill="{bg}"/>
{body}
{extra}
</svg>'''
    open(os.path.join(SVG, out), 'w', encoding='utf-8').write(svg)
    print('wrote', out)

assemble('#FFFFFF', '#1D2637', '#E04D17', 'mark-light.svg')
assemble('#101826', '#E8EEF4', '#E04D17', 'mark-dark.svg')

# ---- 带字组合 ----
LW, LH = 640.0, 640.0
FS = 300 / W  # 图形目标宽 300
# 原始图形中心
cx, cy = W/2, H/2
tx = LW/2 - cx*FS
ty = 218 - cy*FS

def group_scaled(ps, fill):
    inner = '\n'.join(f'  <path d="{d}"/>' for d in ps)
    return (f'<g transform="translate({tx:.2f},{ty:.2f}) scale({FS:.4f})">'
            f'<g transform="{GT}" fill="{fill}" stroke="none" fill-rule="nonzero">\n{inner}\n</g></g>')

def assemble_lockup(bg, dark_fill, orange_fill, en, cn, out):
    body = group_scaled(dark, dark_fill) + '\n' + group_scaled(orange, orange_fill)
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {LW} {LH}" width="640" height="640" role="img" aria-label="Novel Forge 小说锻炉">
<rect width="{LW}" height="{LH}" fill="{bg}"/>
{body}
<text x="320" y="452" text-anchor="middle" font-family="-apple-system, 'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-weight="800" font-size="68" letter-spacing="1" fill="{en}">Novel Forge</text>
<text x="320" y="524" text-anchor="middle" font-family="-apple-system, 'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-weight="500" font-size="30" letter-spacing="12" fill="{cn}">小说锻炉</text>
</svg>'''
    open(os.path.join(SVG, out), 'w', encoding='utf-8').write(svg)
    print('wrote', out)

assemble_lockup('#FFFFFF', '#1D2637', '#E04D17', '#1D2637', '#797D86', 'lockup-light.svg')
assemble_lockup('#101826', '#E8EEF4', '#E04D17', '#FFFFFF', '#AEBECD', 'lockup-dark.svg')
