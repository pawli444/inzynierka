"""Read-only API discovery for the local baseline scan, with exact-origin auth."""
import json
import os
import re
from urllib.parse import urlsplit


def zap_started(zap, target):
    origin = os.environ['NUTRIPLAN_ZAP_ORIGIN']
    scope = '^' + re.escape(origin) + r'(?:/|$).*'
    excluded = re.escape(origin) + r'/api/v1/auth/(?:logout|refresh|password-reset)(?:/|\?|$).*'
    zap.spider.exclude_from_scan(excluded)
    zap.spider.set_option_process_form('false')
    zap.spider.set_option_post_form('false')
    token = os.environ.get('NUTRIPLAN_ZAP_TOKEN')
    if token:
        zap.replacer.add_rule('NutriPlan exact-origin bearer', 'true', 'REQ_HEADER', 'false',
                              'Authorization', 'Bearer ' + token, url=scope)
    evidence = []
    for path in json.loads(os.environ['NUTRIPLAN_ZAP_PATHS']):
        url = origin + path
        host = urlsplit(url).netloc
        request = 'GET ' + url + ' HTTP/1.1\r\nHost: ' + host + '\r\nConnection: close\r\n\r\n'
        messages = zap.core.send_request(request, followredirects='false')
        header = messages[0]['responseHeader']
        status = int(header.split(' ', 2)[1])
        evidence.append({'method': 'GET', 'path': path, 'status': status})
        if path == '/api/v1/users/me' and status != 200:
            raise RuntimeError('Authenticated discovery probe failed')
    with open('/zap/wrk/discovery.json', 'w', encoding='utf-8') as output:
        json.dump(evidence, output, indent=2)
