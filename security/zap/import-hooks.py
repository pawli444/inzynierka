"""Synthetic OpenAPI importer compatibility test. Target is a disposable sink."""
import json
import os
import re
from urllib.parse import urlsplit


def zap_started(zap, target):
    origin = os.environ['NUTRIPLAN_ZAP_IMPORT_ORIGIN']
    name = 'NutriPlan synthetic import'
    context = zap.context.new_context(name)
    zap.context.include_in_context(name, '^' + re.escape(origin) + r'/.*')
    zap.context.exclude_from_context(name, '^' + re.escape(origin) + r'/api/v1/auth/logout(?:\?.*)?$')
    warnings = zap.openapi.import_file('/zap/wrk/openapi.json', target=origin, contextid=context)
    messages = zap.core.messages(baseurl=origin, start=0, count=1000)
    operations = []
    for message in messages:
        request = message['requestHeader'].splitlines()[0].split(' ')
        operations.append({'method': request[0], 'path': urlsplit(request[1]).path})
    with open('/zap/wrk/import-history.json', 'w', encoding='utf-8') as output:
        json.dump({'operations': operations, 'warnings': warnings}, output)
