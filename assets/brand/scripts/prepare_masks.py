from PIL import Image
import numpy as np, os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'svg')
# 原始标识位图：默认读 assets/brand/svg/_src/source.png，也可用环境变量 BRAND_SRC 指定
SRC = os.environ.get('BRAND_SRC', os.path.join(OUT, '_src', 'source.png'))
os.makedirs(os.path.join(OUT, '_src'), exist_ok=True)

im = Image.open(SRC).convert('RGB')
a = np.asarray(im).astype(int)
R, G, B = a[...,0], a[...,1], a[...,2]

# 深蓝图形：低亮度、偏钢蓝
dark = (R < 70) & (G < 80) & (B < 110) & ~((R > 150) & (G < 120) & (B < 70))
# 橙色块
orange = (R > 170) & (G < 120) & (B < 70)

# 图形总边界框（排除下方字标：只取上 62% 高度）
H, W = R.shape
graph = dark | orange
graph[int(H*0.62):, :] = False
ys, xs = np.where(graph)
x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
# 留 24px 边距
pad = 24
x0 = max(0, x0-pad); y0 = max(0, y0-pad)
x1 = min(W, x1+pad); y1 = min(H, y1+pad)
print('bbox', x0, y0, x1, y1, 'size', x1-x0, y1-y0)

def save_pbm(mask, name):
    crop = mask[y0:y1, x0:x1]
    m = Image.fromarray((~crop).astype('uint8')*255, mode='L').convert('1')
    m.save(os.path.join(OUT, name))
    print(name, m.size)

save_pbm(dark, '_src/dark.pbm')
save_pbm(orange, '_src/orange.pbm')

# 保存裁紧的参考位图供核对
Image.open(SRC).convert('RGB').crop((x0,y0,x1,y1)).save(os.path.join(OUT,'_src/_ref_crop.png'))
