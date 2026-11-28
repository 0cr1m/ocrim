"""生成地图使用的抗锯齿箭头。"""
from pathlib import Path
from PIL import Image, ImageDraw


def main():
    """按固定尺寸绘制透明箭头，使用十倍采样。"""
    width, height, inset, factor = 16, 24, 10, 10
    right, bottom, center = width * factor, height * factor, width * factor // 2
    points = [
        (center, 0), (right, bottom - inset * factor), (right, bottom),
        (center, inset * factor), (0, bottom), (0, bottom - inset * factor),
    ]
    image = Image.new('RGBA', (right, bottom), (0, 0, 0, 0))
    ImageDraw.Draw(image).polygon(points, fill=(255, 255, 255, 255))
    output = Path(__file__).resolve().parents[2] / 'src' / 'assets' / 'img' / 'arrow1.png'
    image.resize((width, height), Image.Resampling.LANCZOS).save(output)


if __name__ == '__main__':
    main()
