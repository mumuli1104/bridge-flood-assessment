"""示例桥迁移验收。运行位置、输入文件和技能目录均可包含空格或中文。"""
import argparse
from copy import copy
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / 'baseline/示例桥_20年一遇_洪评计算表.xlsx'
INPUT = ROOT / 'fixtures/bridge-20y.json'


class Mismatch(Exception):
    pass


def equal(label, actual, expected):
    if actual != expected:
        raise Mismatch(f'{label}：实际 {actual!r}，预期 {expected!r}')


def close(label, actual, expected, tol=1e-7):
    if type(actual) not in (int, float) or not math.isclose(
            actual, expected, rel_tol=0, abs_tol=tol):
        raise Mismatch(f'{label}：实际 {actual!r}，预期 {expected!r}，允许绝对误差 {tol}')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def verify_files():
    for line in (ROOT / 'baseline/SHA256SUMS').read_text(encoding='utf-8').splitlines():
        digest, name = line.split('  ', 1)
        equal(name, hashlib.sha256((ROOT / name).read_bytes()).hexdigest(), digest)


def verify_values(book, spec):
    tolerances = spec['允许绝对误差']
    special = {
        ('断面水力', 'B9'): '流量_m3s',
        ('断面水力', 'B11'): '阻水率_百分点', ('总结表', 'K2'): '阻水率_百分点',
        ('桥梁壅水', 'B2'): '壅水高度_m', ('总结表', 'L2'): '壅水高度_m',
    }
    for sheet, cells in spec['工作表缓存基准'].items():
        for addr, value in cells.items():
            key = special.get((sheet, addr), '其余数值_按原表单位')
            close(f'{sheet}!{addr}', book[sheet][addr].value, value, tolerances[key])


def verify_layout(book, ref):
    equal('工作表名称及顺序', book.sheetnames, ref.sheetnames)
    s, template = book.worksheets[0], ref.worksheets[0]
    equal('总结表尺寸', (s.max_row, s.max_column), (2, 16))
    equal('总结表合并区域', str(s.merged_cells), str(template.merged_cells))
    def widths(sheet):
        return {n: (item.width, bool(item.hidden))
                for item in sheet.column_dimensions.values() for n in range(item.min, item.max + 1)}
    equal('总结表列宽与可见性', widths(s), widths(template))
    for r in (1, 2):
        equal(f'总结表第{r}行高度', s.row_dimensions[r].height, template.row_dimensions[r].height)
        for c, orig in zip(s[r], template[r]):
            if r == 1 or c.column not in range(11, 15):
                equal(f'总结表!{c.coordinate}', c.value, orig.value)
            for attr in ('font', 'fill', 'border', 'alignment', 'number_format'):
                equal(f'总结表!{c.coordinate} {attr}', copy(getattr(c, attr)), copy(getattr(orig, attr)))


def verify_links(book, ref):
    for addr in ('K2', 'L2', 'M2'):
        equal('总结表!'+addr,book['总结表'][addr].value,ref['总结表'][addr].value)
    equal('一般冲刷公式',book['一般冲刷']['C2'].value,ref['一般冲刷']['C2'].value)
    region = "'逐墩局部冲刷'!F2:F3"
    equal('最大坑深公式',book['总结表']['N2'].value,f'=IF(COUNT({region})=2,MAX({region}),"")')
    for addr in ('G2','H2','G3','H3'):
        equal('控制估算高程留空 '+addr,book['逐墩局部冲刷'][addr].value,None)


def verify_details(book, ref):
    for name in ['桥位资料', '断面测点', '桥墩资料', '断面水力', '桥梁壅水', '一般冲刷', '逐墩局部冲刷']:
        s, tmpl = book[name], ref[name]
        if name == '逐墩局部冲刷':
            equal('逐墩明细尺寸',(s.max_row,s.max_column),(3,10))
            equal('局部坑深列',s['F1'].value,'局部冲刷深度 hᵦ（m）')
            equal('一般冲刷线高程列',s['G1'].value,'该墩一般冲刷线高程（m）')
            equal('局部冲刷坑底列',s['H1'].value,'该墩局部冲刷坑底高程（m）')
            for i in (2,3):
                equal('墩号',s[f'A{i}'].value,tmpl[f'A{i}'].value)
                equal('水深来源',s[f'I{i}'].value,tmpl[f'H{i}'].value)
                equal('冲刷分支',s[f'J{i}'].value,tmpl[f'I{i}'].value)
            continue
        equal(name+' 尺寸', (s.max_row, s.max_column), (tmpl.max_row, tmpl.max_column))
        for row in tmpl:
            for cell in row:
                v = s[cell.coordinate].value
                if name == '桥位资料' and cell.coordinate == 'B2':
                    # 路径为技能内置示例时 CLI 才标为“演示工况”。
                    equal('演示输入来源标记', v in ('当前填写工况', '演示工况'), True)
                elif not isinstance(cell.value, (float, int)):
                    equal(f'{name}!{cell.coordinate}', v, cell.value)
                elif name in ('桥位资料', '断面测点', '桥墩资料') or cell.column == 1:
                    close(f'{name}!{cell.coordinate}', v, cell.value)
    log = list(book['计算过程'].values)
    for term in ('曼宁公式', 'A.2.3-1', 'A.3.5-6', 'A.3.5-13', 'JTG C30', '一般冲刷线'):
        equal('计算过程记录 '+term, any(term in str(cell) for row in log for cell in row), True)


def verify_logic(book, cfg, spec):
    h, back, gen, local, summary = [book[name] for name in
        ('断面水力', '桥梁壅水', '一般冲刷', '逐墩局部冲刷', '总结表')]
    def val(sheet, addr):
        return sheet[addr].value
    area, perimeter, maximum = [val(h, addr) for addr in ('B3', 'B4', 'B6')]
    discharge = area * (area / perimeter)**(2/3) * math.sqrt(cfg['slope']/1000) / cfg['n']
    close('曼宁流量与坡降单位', val(h, 'B9'), discharge, 1e-6)
    close('阻水面积占比（百分点）', val(summary, 'K2'), 100 * val(h, 'B10') / area)
    p = area / val(h, 'B13')  # 正交、中等土的示例分支
    v = discharge / area
    close('壅水 ΔZ', val(back, 'B2'), cfg['eta'] * ((v*2*p/(p+1))**2-v**2), 1e-9)
    hp = (cfg['a']*discharge/val(h, 'B12')*(maximum/val(h, 'B14'))**(5/3)/(0.33/cfg['il']))**(5/8)
    close('一般冲刷后最大水深', val(gen, 'A2'), hp)
    close('一般冲刷独立列示', val(summary, 'M2'), hp - maximum)
    depths = []
    for i, (x, _, width) in enumerate(cfg['piers'], 2):
        (x1,y1),(x2,y2) = next((a,b) for a,b in zip(cfg['points'],cfg['points'][1:]) if a[0]<=x<=b[0])
        h0 = cfg['z'] - (y1 + (y2-y1)*(x-x1)/(x2-x1))
        close(f'第{i-1}墩原水深', val(local, f'C{i}'), h0)
        close(f'第{i-1}墩采用水深', val(local, f'D{i}'), hp)
        equal(f'第{i-1}墩深水分支', hp/width >= 2.5, True)
        approach = 0.33*hp**(3/5)/cfg['il']
        hb = 0.83*cfg['k']*width**0.6*cfg['il']**1.25*approach
        close(f'第{i-1}墩墩前流速', val(local, f'E{i}'), approach)
        close(f'第{i-1}墩公式坑深', val(local, f'F{i}'), hb)
        equal(f'第{i-1}墩缺少同墩一般冲刷线', val(local, f'G{i}'), None)
        equal(f'第{i-1}墩缺少同墩坑底高程', val(local, f'H{i}'), None)
        depths.append(hb)
    close('总结表最大局部冲刷深度', val(summary, 'N2'), max(depths))
    equal('控制墩号', val(local, f'A{2+depths.index(max(depths))}'), spec['控制墩号'])


def run_skill(skill, src, target):
    result = subprocess.run(['node', str(skill/'scripts/calculate.cjs'), str(src), str(target)],
                            capture_output=True, encoding='utf-8', timeout=90)
    if result.returncode:
        raise Mismatch('技能运行失败：'+result.stderr.strip())
    return json.loads(result.stdout)


def verify_cli(output, spec):
    values = spec['工作表缓存基准']
    for key, sheet, cell, tol in [('流量','断面水力','B9',1e-6), ('阻水率','总结表','K2',1e-7),
                                  ('壅水高度','总结表','L2',1e-9), ('一般冲刷深度','总结表','M2',1e-7)]:
        close('CLI '+key, output[key], values[sheet][cell], tol)
    equal('CLI 墩数', len(output['逐墩']), 2)
    for i, row in enumerate(output['逐墩'], 2):
        equal('CLI 墩号', row['墩号'], i-1)
        for field, col in [('原水深','C'),('局部冲刷深度','F')]:
            close('CLI '+field, row[field], values['逐墩局部冲刷'][f'{col}{i}'])


def variants(skill, cfg, tmp, spec):
    swapped = dict(cfg, piers=cfg['piers'][::-1], plotCode='00102003004005006')
    src, target = tmp/'换序.json', tmp/'换序.xlsx'
    src.write_text(json.dumps(swapped, ensure_ascii=False), encoding='utf-8')
    run_skill(skill, src, target)
    s = load_workbook(target, data_only=True)
    equal('图斑编码文本及前导零', s['总结表']['B2'].value, swapped['plotCode'])
    base = spec['工作表缓存基准']['逐墩局部冲刷']
    for row, addr in [(2,'F3'), (3,'F2')]:
        close('墩位换序后的坑深', s['逐墩局部冲刷'][f'F{row}'].value, base[addr])
    close('换序后仍取主槽墩', s['总结表']['N2'].value, base['F3'])
    src, target = tmp/'同墩水深.json', tmp/'同墩水深.xlsx'
    piers = [cfg['piers'][0] + [3.25], cfg['piers'][1]]
    src.write_text(json.dumps(dict(cfg, piers=piers), ensure_ascii=False), encoding='utf-8')
    out = run_skill(skill, src, target)
    detail = load_workbook(target, data_only=True)['逐墩局部冲刷']
    close('一般冲刷线高程', detail['G2'].value, cfg['z'] - 3.25)
    close('坑底高程', detail['H2'].value, cfg['z'] - 3.25 - detail['F2'].value)
    close('CLI 坑底高程', out['逐墩'][0]['坑底高程'], detail['H2'].value)
    equal('另一墩仍缺同墩水深', detail['H3'].value, None)
    src, target = tmp/'无墩.json', tmp/'无墩.xlsx'
    src.write_text(json.dumps(dict(cfg, piers=[]), ensure_ascii=False), encoding='utf-8')
    out = run_skill(skill, src, target)
    equal('无墩 CLI', out['逐墩'], [])
    s = load_workbook(target, data_only=True)
    for addr in ('K2','L2','N2'):
        close('无墩总结表!'+addr, s['总结表'][addr].value, 0, 1e-9)
    close('无墩天然流量', s['断面水力']['B9'].value, spec['工作表缓存基准']['断面水力']['B9'], 1e-6)


def negative_tests(candidate, ref, cfg, spec):
    # 只改内存里的副本，分别攻测公式、缓存值和格式三个入口。
    for sheet, addr, corrupt, check, label, cached in [
        ('逐墩局部冲刷','G2',"=F2+D2-C2",lambda b: verify_links(b,ref),'错误填入一般冲刷线',False),
        ('总结表','N2',"=M2+MAX('逐墩局部冲刷'!F2:F3)",lambda b: verify_links(b,ref),'汇总重叠加',False),
        ('总结表','N2',0,lambda b: verify_logic(b,cfg,spec),'坑深误清零',True),
        ('总结表','N2',0.8604766139315322,lambda b: verify_logic(b,cfg,spec),'错误控制墩',True),
        ('总结表','L2','0.00',lambda b: verify_layout(b,ref),'壅水显示精度丢失',False),
    ]:
        book = load_workbook(candidate, data_only=cached)
        cell = book[sheet][addr]
        if label == '壅水显示精度丢失':
            cell.number_format = corrupt
        else:
            cell.value = corrupt
        try:
            check(book)
        except Mismatch:
            print('  已检出：'+label)
        else:
            raise Mismatch('错误未被检出：'+label)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    group = ap.add_mutually_exclusive_group()
    group.add_argument('--skill', type=Path, help='待验收的解压技能目录')
    group.add_argument('--workbook', type=Path, help='仅检查同一示例输入导出的工作簿')
    ap.add_argument('--out', type=Path, help='保存本次主工况工作簿的新路径')
    args = ap.parse_args()
    if args.workbook and args.out:
        ap.error('--out 仅适用于运行技能的模式')
    verify_files()
    cfg, spec = read_json(INPUT), read_json(ROOT/'baseline/expected.json')
    ref = load_workbook(REF)
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        if args.workbook:
            candidate = args.workbook
        else:
            skill = args.skill
            if skill is None:
                with zipfile.ZipFile(ROOT/'dist/bridge-flood-assessment.zip') as z:
                    z.extractall(tmp)
                skill = tmp/'bridge-flood-assessment'
            candidate = tmp/'本次结果.xlsx'
            verify_cli(run_skill(skill.resolve(), INPUT, candidate), spec)
            print('通过：CLI 主工况及逐墩输出')
        raw, data = load_workbook(candidate), load_workbook(candidate, data_only=True)
        verify_layout(raw, ref)
        print('通过：九张工作表及总结表 A 至 P 列格式')
        verify_details(raw, ref)
        verify_links(raw, ref)
        print('通过：输入明细、计算过程及跨表公式')
        verify_values(data, spec)
        verify_logic(data, cfg, spec)
        print('通过：全精度成果及独立算式复核')
        if not args.workbook:
            variants(skill.resolve(), cfg, tmp, spec)
            print('通过：桥墩换序、图斑文本编码、无墩工况')
        negative_tests(candidate, ref, cfg, spec)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            with args.out.open('xb') as out:
                out.write(candidate.read_bytes())
    print('PASS｜'+('单工作簿核验' if args.workbook else '技能迁移回归验收'))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('FAIL｜'+str(error), file=sys.stderr)
        sys.exit(1)
