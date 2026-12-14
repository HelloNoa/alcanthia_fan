"""Read combat tables as literals; never execute downloaded JavaScript."""
import ast
import json
import math
import operator
import re


def sync_combat_data(source, data):
    from regen_names import parent_object, split_top
    formatters = set(re.findall(r'function ([\w$]+)\(t\)\{return t\.toLocaleString\(\)\}', source))
    helpers = dict(re.findall(r'function ([\w$]+)\(t\)\{return ([^{};]+)\}', source))

    object_helpers = {}
    for name, body in re.findall(r'function ([\w$]+)\(t\)\{return\{([^{}]+)\}\}', source):
        object_helpers[name] = dict(split_top('{' + body + '}'))

    def expand(expr, depth=0):
        expr = re.sub(r'([\w$]+)\(([^()]*)\)\.([a-z]+)',
            lambda m: '(' + re.sub(r'\bt\b', '(' + m[2] + ')', object_helpers[m[1]][m[3]]) + ')' if m[1] in object_helpers and m[3] in object_helpers[m[1]] else m[0], expr)
        if depth > 12:
            raise ValueError('Combat formula recursion')
        # Only known one-argument arithmetic helpers are expanded. Formatting is
        # stripped separately below; arbitrary statements/calls are rejected.
        pattern = r'(?<![.\w])([A-Za-z_$][\w$]*)\(([^()]*)\)'
        def sub(m):
            name, arg = m.groups()
            if name not in helpers:
                raise ValueError('Unsupported combat helper: ' + name)
            body = re.sub(r'\bt\b', '(' + arg + ')', helpers[name])
            return '(' + expand(body, depth + 1) + ')'
        old = None
        while old != expr:
            old, expr = expr, re.sub(pattern, sub, expr)
        return expr

    def number(expr, enhancement):
        tree = ast.parse(expand(expr).replace('Math.', ''), mode='eval')
        binary = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
                  ast.Div: operator.truediv, ast.Pow: operator.pow}
        functions = {'floor': math.floor, 'ceil': math.ceil, 'round': lambda x: math.floor(x + .5),
                     'pow': pow, 'min': min, 'max': max}
        def walk(node):
            if isinstance(node, ast.Constant) and type(node.value) in (int, float): return node.value
            if isinstance(node, ast.Name) and node.id == 't': return enhancement
            if isinstance(node, ast.BinOp) and type(node.op) in binary: return binary[type(node.op)](walk(node.left), walk(node.right))
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
                return (-1 if isinstance(node.op, ast.USub) else 1) * walk(node.operand)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in functions and not node.keywords:
                return functions[node.func.id](*(walk(arg) for arg in node.args))
            raise ValueError('Unsupported combat expression: ' + expr)
        return walk(tree.body)

    def literal(value, enhancement=0):
        value = value.strip()
        if value.startswith('"'): return json.loads(value)
        if value.startswith('{'): return {k: literal(v, enhancement) for k, v in split_top(value)}
        if value.startswith('['): return array(value, enhancement)
        if value in ('true', '!0'): return True
        if value in ('false', '!1'): return False
        if value == 'null': return None
        return number(value, enhancement)

    # Split array values without confusing commas in nested objects or strings.
    def array(value, enhancement):
        from regen_names import match_delim
        body = value[1:-1]; out = []; i = 0
        while i < len(body):
            if body[i] in ' ,': i += 1; continue
            if body[i] in '{[':
                end = match_delim(body, i) + 1
            elif body[i] == '"':
                _, length = json.JSONDecoder().raw_decode(body[i:]); end = i + length
            else:
                end = body.find(',', i)
                if end < 0: end = len(body)
            out.append(literal(body[i:end], enhancement)); i = end
        return out
    obj = parent_object(source, 'herbal_tonic:{description:')
    if not obj: raise ValueError('Production combat potions missing')
    combat, descriptions = {}, {}
    for code, entry in split_top(obj):
        fields = dict(split_top(entry))
        effects = fields['effects'].split('=>', 1)[1]
        desc = fields['description'].split('=>', 1)[1]
        template = re.search(r'`([^`]+)`', desc)
        base_match = re.search(r'"([^"]+)"$', desc) or re.search(r'\?"([^"]+)":', desc)
        if not base_match: raise ValueError('Unsupported potion description: ' + code)
        base = base_match.group(1)
        formula = None
        if template:
            # The outer display-number helper is formatting only.
            formula = template.group(1)
            def expression(m):
                expr = m.group(1)
                wrapper = re.fullmatch(r'([\w$]+)\((.*)\)', expr)
                if wrapper and wrapper.group(1) in formatters: expr = wrapper.group(2)
                number(expr, 0)  # reject anything outside the numeric grammar
                return '${' + re.sub(r'\bt\b', 'e', ast.unparse(ast.parse(expand(expr), mode='eval'))) + '}'
            formula = re.sub(r'\$\{([^}]+)\}', expression, formula)
        levels = [literal(effects, level) for level in range(41)]
        description = re.sub(r'\$\{([^}]+)\}', lambda m: format(number(re.sub(r"\be\b", "t", m.group(1)), 0), "g"), formula) if formula else base
        combat[code] = {'description': description, 'effects': levels}
        descriptions[code] = {'formula': formula, 'base': base,
            'targets': list(dict.fromkeys(e['target'] for e in levels[0] if 'target' in e)),
            'ops': list(dict.fromkeys(e['op'] for e in levels[0])),
            'statuses': list(dict.fromkeys(e['status'] for e in levels[0] if 'status' in e))}
    if len(combat) < 50: raise ValueError('Incomplete potion combat table')
    data['potion_combat'], data['potion_effects'] = combat, descriptions
    # Adventurer definitions contain only literal data, including their skills.
    table = parent_object(source, 'sorin:{title:')
    if not table: raise ValueError('Adventurer table missing')
    data['adventurers'] = literal(table)
    if len(data['adventurers']) < 20: raise ValueError('Incomplete adventurer table')
    # Production monster basics use one small declarative skill constructor.
    monsters = parent_object(source, 'wolf:{name:')
    helper = re.search(r'([\w$]+)=\(t,e,n=1,i=`monskill_\$\{t\}_atk`\)=>\(\{id:`\$\{t\}_atk`,spriteKey:i,name:e,description:"기본 공격",type:"attack",coefficient:n,mpCost:0,cooldown:0\}\)', source)
    if not monsters or not helper: raise ValueError('Monster literal/attack constructor changed')
    def basic(m):
        code, name, coefficient, sprite = m.groups()
        return '{id:' + json.dumps(code+'_atk') + ',spriteKey:' + json.dumps(sprite or 'monskill_'+code+'_atk') + ',name:' + json.dumps(name) + ',description:"기본 공격",type:"attack",coefficient:' + (coefficient or '1') + ',mpCost:0,cooldown:0}'
    monsters = re.sub(re.escape(helper.group(1)) + r'\("([a-z_]+)","([^"\\]+)"(?:,([.0-9]+))?(?:,"([a-z_]+)")?\)', basic, monsters)
    data['monsters'] = literal(monsters)
    data['equipment_stats'] = literal(parent_object(source, 'dia_scepter:{atk:'))
    data['refinement_effects'] = literal(parent_object(source, 'atk_percent:{name:'))
    zones = parent_object(source, 'beginner_forest:{name:')
    if not zones: raise ValueError('Zone table missing')
    for code, entry in split_top(zones):
        fields = dict(split_top(entry))
        data.setdefault('zones', {}).setdefault(code, {}).update({key: literal(fields[key]) for key in ('name','rule','monsters')})
    data['gem_effects'].update({
        'refined_fluorite': {'name':'형광 축적', 'desc':'피격 5회마다 적 전체 ATK × (강화도+1) × 0.1 피해. 같은 종류는 최고 강화도만 적용'},
        'refined_amber': {'name':'고대의 속박', 'desc':'공격 시 (강화도+1) × 5% 확률로 기절. 같은 종류는 최고 강화도만 적용'},
        'refined_crystal': {'name':'마력 흡수', 'desc':'받은 피해의 (강화도+1) × 10%를 MP로 환원. 같은 종류는 최고 강화도만 적용'},
        'opal': {'name':'무지갯빛 공명', 'desc':'ATK·DEF +(강화도+1), HP·MP +(강화도+1)×2. 같은 종류는 최고 강화도만 적용'},
        'pearl': {'name':'진주의 품', 'desc':'다음 세공 시 장비 강화도와 진주 강화도+1 중 높은 값 적용. 성공률이 높아지면 성공 여부와 무관하게 소모'},
    })
    if '횟수제 포션 효과를 최대' not in source or '포션 제거' not in source:
        raise ValueError('Depletion potion use definition changed')
    data.setdefault('potion_use_effects', {})['depletion_potion'] = {
        'formula': '횟수제 포션 효과를 최대 ${e+1}개 선택해서 제거',
        'base': '횟수제 포션 효과를 선택해서 제거 (강화도+1개)'}
    data.setdefault('transmute_effects', {})['depletion_potion'] = '농축 플라스크에 마지막으로 담은 포션을 제거 (강화도에 따라 제거 개수 증가)'

    uses = data.setdefault('potion_use_effects', {})
    uses['plague_potion'] = {'formula':'선택 식물을 주변 8방향의 빈칸으로 최대 ${1+e}개 복제 (+0). 복제된 식물에서 이어서 확산하며 울타리에 막힘', 'base':'주변 8방향 빈칸으로 연쇄 복제 (+0). 식물·장식물·울타리를 건너뛰지 않음'}
    uses['phantom_potion'] = {'formula':'선택 식물 주변 8칸 중 빈칸 1곳에 복제 (강화도 최대 ${e}). 울타리에 막힘', 'base':'주변 8칸 중 빈칸 1곳에 복제. 울타리에 막힘'}
    uses['sunset_potion'] = {'formula':'선택 식물부터 상하좌우로 이어진 자체 숙성 작물 최대 ${1+e}그루 즉시 숙성', 'base':'자체 숙성 작물만 적용. 빈칸·대상이 아닌 식물·울타리를 건너뛰지 않음. 석양 절벽의 일반 작물 제외'}
