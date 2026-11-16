"""Authenticated active scan on disposable application fixtures only."""
import json
import functools
import collections
import zap_common
import os
import re
import time
from urllib.parse import urlsplit

ORIGIN = os.environ['NUTRIPLAN_ACTIVE_ORIGIN']
TOKEN = os.environ['NUTRIPLAN_ACTIVE_TOKEN']
POLICY_STARTED = None
ZAP = None


def messages(zap):
    records = []
    start = 0
    while True:
        page = zap.core.messages(baseurl=ORIGIN, start=start, count=1000)
        if not page:
            break
        for message in page:
            header = message['requestHeader']
            first = header.splitlines()[0].split(' ')
            response = message.get('responseHeader', '').split(' ', 2)
            plugin = re.search(r'^X-ZAP-Scan-ID:\s*(.+)$', header, re.M | re.I)
            record = {'method': first[0], 'path': urlsplit(first[1]).path,
                      'status': int(response[1]) if len(response) > 1 and response[1].isdigit() else 0,
                      'activeRule': plugin.group(1).strip() if plugin else None}
            records.append(record)
        start += len(page)
    return records


def save(name, value):
    with open('/zap/wrk/' + name, 'w', encoding='utf-8') as output:
        json.dump(value, output, indent=2)


def probe(zap):
    request = 'GET ' + ORIGIN + '/api/v1/users/me HTTP/1.1\r\nHost: ' + urlsplit(ORIGIN).netloc + '\r\n\r\n'
    result = zap.core.send_request(request, followredirects='false')
    status = int(result[0]['responseHeader'].split(' ', 2)[1])
    if status != 200:
        raise RuntimeError('Authenticated active-scan probe failed')
    return status


def zap_started(zap, target):
    global ZAP
    ZAP = zap
    name = 'NutriPlan active fixture'
    zap.context.new_context(name)
    zap.context.include_in_context(name, '^' + re.escape(ORIGIN) + r'/api/v1/.*')
    zap.context.exclude_from_context(name, '^' + re.escape(ORIGIN) + r'/api/v1/auth/logout(?:\?.*)?$')
    zap.context.export_context(name, '/zap/wrk/active.context')
    zap.context.remove_context(name)
    zap.replacer.add_rule('NutriPlan exact-origin bearer', 'true', 'REQ_HEADER', 'false',
                          'Authorization', 'Bearer ' + TOKEN,
                          url='^' + re.escape(ORIGIN) + r'/api/v1/.*')
    probe(zap)


def importing_openapi(target_url, target_file):
    # The pinned packaged scan omits contextId when calling import_file.
    # Supplying it preserves OpenAPI data-driven path nodes in the named context.
    ZAP.openapi.import_file = functools.partial(ZAP.openapi.import_file, contextid=zap_common.context_id)


def zap_active_scan(zap, target, policy):
    global POLICY_STARTED
    save('import-evidence.json', {'operations': messages(zap), 'authenticatedProbe': probe(zap)})
    for scanner in zap.ascan.scanners(policy):
        zap.ascan.set_scanner_attack_strength(scanner['id'], 'LOW', scanpolicyname=policy)
    zap.ascan.set_option_thread_per_host(2)
    zap.ascan.set_option_max_rule_duration_in_mins(1)
    zap.ascan.set_option_max_scan_duration_in_mins(8)
    zap.ascan.set_option_inject_plugin_id_in_header(True)
    # Credential brute force/account locking and optimizer load are tested separately.
    # They remain imported, but avoid exhausting the fixture before other rules run.
    zap.ascan.exclude_from_scan('^' + re.escape(ORIGIN) + r'/api/v1/(?:auth/(?:login|logout)|meal-plans/generate)(?:\?.*)?$')
    POLICY_STARTED = time.monotonic()
    return zap, ORIGIN + '/api/v1/', policy


def zap_pre_shutdown(zap):
    scans = zap.ascan.scans
    scan = scans[-1] if scans else None
    progress = zap.ascan.scan_progress(scan['id']) if scan else None
    elapsed = time.monotonic() - POLICY_STARTED if POLICY_STARTED is not None else None
    with open('/zap/wrk/expected.json', encoding='utf-8') as source:
        expected = json.load(source)
    templates = [(key, re.compile('^' + re.sub(r'\\\{[^}]+\\\}', '[^/]+', re.escape(key.split(' ', 1)[1])) + '$')) for key in expected]
    counts = collections.Counter()
    rules = collections.Counter()
    statuses = collections.Counter()
    failures = []
    active = 0
    for record in messages(zap):
        statuses[str(record['status'])] += 1
        if not record['activeRule']:
            continue
        active += 1
        rules[record['activeRule']] += 1
        key = next((key for key, regex in templates if key.startswith(record['method'] + ' ') and regex.match(record['path'])), '(unmatched)')
        counts[key] += 1
        if record['status'] >= 500 and len(failures) < 50:
            failures.append({'operation': key, 'status': record['status'], 'rule': record['activeRule']})
    save('active-evidence.json', {'activeRequests': active, 'activeRuleCounts': dict(rules),
                                'statusCounts': dict(statuses), 'activeOperationCounts': dict(counts),
                                'serverErrorSamples': failures, 'scans': scans, 'progress': progress,
                                'elapsedSeconds': elapsed, 'postScanAuthenticatedProbe': probe(zap),
                                'possiblyTimeLimited': elapsed is None or elapsed >= 470})
