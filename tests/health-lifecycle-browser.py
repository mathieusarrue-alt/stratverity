"""HTTPS loopback Health lifecycle fixture; no provider or production activation.

Global Python runs the browser. Qualification Python runs --backend-fixture
without importing Playwright or cryptography. Only static synthetic text is
submitted; it is never executed as a customer strategy.
"""
import argparse
from contextlib import ExitStack, closing
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import ipaddress
import json
from pathlib import Path
import queue
import re
import shutil
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'def run(bars):\n    return []\n'
OLD_SHA = '26a30b5ef21748ba79398d92f97fe6a123f1f7fb138ce6c63b1729956c24224f'
SITE = re.compile(r'https://127\.0\.0\.1:[1-9][0-9]{0,4}\Z')
UPSTREAM = re.compile(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}\Z')


def helpers():
    path = ROOT/'tests/health-unavailable-browser.py'
    if hashlib.sha256(path.read_bytes()).hexdigest() != OLD_SHA:
        raise RuntimeError('Historical helper pin differs')
    spec = importlib.util.spec_from_file_location('health_unavailable_fixture_helpers', path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def backend_fixture(args):
    if (not args.backend.is_absolute() or not SITE.fullmatch(args.site or '')
            or args.fixture_dir is None or not args.fixture_dir.is_absolute()):
        raise ValueError('Explicit HTTPS loopback fixture paths required')
    sys.path.insert(0, str(args.backend))
    from fastapi import FastAPI
    import uvicorn
    import audit_app.health_check as health
    from audit_app.api.eligibility_fastapi import build_eligibility_router
    from audit_app.api.eligibility_http import EligibilityHttpAdapter
    from audit_app.api.health_check_http import build_health_check_router
    from audit_app.eligibility import (EligibilityService, PseudonymousKeyFactory,
        SQLiteEligibilityRegistry, SQLiteProofConsumptionRegistry, SignedProofCodec)
    from audit_app.health_check.attempts import (HealthAttemptLimits, SQLiteHealthAttempts,
        migrate_health_attempts)
    database = args.fixture_dir/'disposable-health.sqlite'
    registry = SQLiteEligibilityRegistry(database)
    has_retention = args.expired_result or args.reverify_email
    fixture_clock = [datetime.now(timezone.utc)] if has_retention else None
    clock_options = {'clock':lambda: fixture_clock[0]} if has_retention else {}
    service = EligibilityService(registry=registry, proof_consumptions=SQLiteProofConsumptionRegistry(database),
        keys=PseudonymousKeyFactory(b'fixture-browser-identity-secret-32bytes-plus'),
        proofs=SignedProofCodec(b'fixture-browser-proof-secret-32bytes-plus', key_id='browser-fixture'),
        **clock_options)
    migrate_health_attempts(database)
    retention_options = {}
    if has_retention:
        from audit_app.health_check.result_retention import MIGRATIONS, SQLiteHealthResultRetention
        with closing(sqlite3.connect(database)) as connection:
            for migration in MIGRATIONS:
                connection.executescript(migration.read_text(encoding='utf-8'))
            connection.execute('BEGIN IMMEDIATE')
            SQLiteHealthResultRetention.configure(connection, policy_version='fixture-browser-retention-v1',
                activated_at=fixture_clock[0])
            connection.commit()
        retention = SQLiteHealthResultRetention(database,
            policy_version='fixture-browser-retention-v1', activated_at=fixture_clock[0])
        retention_options['result_retention'] = retention
    limits = HealthAttemptLimits(max_attempts=3, max_result_bytes=65536, max_owner_rows=2,
        max_total_rows=4, max_owner_reserved_bytes=131072, max_total_reserved_bytes=262144)
    attempts = SQLiteHealthAttempts(service, limits=limits, **clock_options, **retention_options)
    sent = []; scans = [0]; original = health.scan_source
    class CaptureEmail:
        def send_verification_link(self, *, email, url):
            if email != 'fixture@example.invalid':
                raise ValueError('Unexpected synthetic recipient')
            sent.append(url)  # private process memory; no sender or network client
    adapter = EligibilityHttpAdapter(service=service, email_sender=CaptureEmail(), public_origin=args.site,
        channel='website', confirmation_path='/api/eligibility/email/confirm',
        success_path='/health-check?email=verified')
    def scanner(code):
        if code != SOURCE:
            raise RuntimeError('Unexpected static fixture source')
        scans[0] += 1
        if scans[0] == 1:
            raise OSError('SYNTHETIC_TECHNICAL_FAILURE')
        return original(code)
    health.scan_source = scanner
    app = FastAPI()
    app.include_router(build_eligibility_router(adapter))
    app.include_router(build_health_check_router((args.site,), adapter,
        health_attempts=attempts, health_profile_version='fixture-browser-v1'))
    http_counts = {'session_posts':0, 'email_requests':0}
    reverify_baseline = None
    def private_identity():
        with closing(registry._connect()) as connection:
            rows = connection.execute('''SELECT h.owner_ref,h.binding_sha,h.grant_id,h.source_sha,
                h.profile_sha,g.device_key,g.normalized_content_hash,h.attempts,h.generation,h.result_sha,
                w.state,w.first_available_at,w.expires_at,w.result_sha
                FROM health_attempts h JOIN eligibility_grants g ON g.grant_id=h.grant_id
                JOIN health_result_retention_windows w ON w.attempt_id=h.attempt_id''').fetchall()
        if len(rows) != 1 or rows[0]['state'] != 'PUBLISHED':
            raise RuntimeError('Expected one published result for email reverification')
        return tuple(rows[0])  # private memory only, never emitted
    if args.reverify_email:
        @app.middleware('http')
        async def count_verification(request, call_next):
            if request.method == 'POST':
                if request.url.path == '/v1/eligibility/session':
                    http_counts['session_posts'] += 1
                elif request.url.path == '/v1/eligibility/email/request':
                    http_counts['email_requests'] += 1
            return await call_next(request)
    @app.get('/auth/v1/settings')
    def settings():
        return {'external':{}}
    listener = socket.socket(); listener.bind(('127.0.0.1', 0)); listener.listen(32)
    server = uvicorn.Server(uvicorn.Config(app, log_level='error', access_log=False))
    thread = threading.Thread(target=server.run, kwargs={'sockets':[listener]}, daemon=True); thread.start()
    def emit(value):
        print(json.dumps(value), flush=True)
    try:
        deadline = time.monotonic()+20
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError('Fixture backend unavailable')
            time.sleep(.01)
        emit({'ready':True, 'site':args.site, 'upstream':f'http://127.0.0.1:{listener.getsockname()[1]}',
              'eligibility':True, 'lifecycle':True})
        for line in sys.stdin:
            command = line.strip()
            if command == 'link':
                if len(sent) not in ({1,2} if args.reverify_email else {1}):
                    raise RuntimeError('Expected exactly one captured synthetic message')
                emit({'url':sent[-1]})  # private pipe only, never written into proof
            elif command == 'inspect':
                with registry._connect() as connection:
                    rows = connection.execute('SELECT status,attempts,generation,result_sha FROM health_attempts').fetchall()
                    grants = connection.execute('SELECT count(*) FROM eligibility_grants').fetchone()[0]
                    windows = connection.execute('SELECT state,reserved_at,first_available_at,expires_at,result_sha '
                        'FROM health_result_retention_windows').fetchall() if has_retention else None
                inspection = {'scans':scans[0], 'grants':grants, 'rows':len(rows), 'messages':len(sent),
                              'attempts':[dict(row) for row in rows]}
                if has_retention:
                    inspection['retention_windows'] = [dict(row) for row in windows]
                if args.reverify_email:
                    inspection.update(http_counts)
                    if reverify_baseline is not None:
                        inspection['identity_and_retention_stable'] = private_identity() == reverify_baseline
                emit(inspection)
            elif command == 'advance-email' and args.reverify_email:
                if reverify_baseline is not None or len(sent) != 1 or scans[0] != 2:
                    raise RuntimeError('Email advance requires the first completed cache only')
                reverify_baseline = private_identity()
                fixture_clock[0] += timedelta(hours=13)
                emit({'advanced_hours':13,'identity_and_retention_stable':private_identity() == reverify_baseline})
            elif command == 'expire' and args.expired_result:
                # Trusted fixture control, not an HTTP endpoint or public auth
                # renewal: commit expiry at its real deadline, then restore the
                # original clock so the existing short-lived cookies are valid.
                original_time = fixture_clock[0]
                try:
                    with closing(registry._connect()) as connection:
                        connection.execute('BEGIN IMMEDIATE')
                        rows = connection.execute('SELECT attempt_id,status FROM health_attempts').fetchall()
                        windows = connection.execute('SELECT state,expires_at FROM health_result_retention_windows').fetchall()
                        if len(rows) != 1 or rows[0]['status'] != 'SUCCEEDED' or len(windows) != 1 or windows[0]['state'] != 'PUBLISHED':
                            raise RuntimeError('Expected one published synthetic result')
                        fixture_clock[0] = datetime.fromisoformat(windows[0]['expires_at'])
                        if fixture_clock[0].tzinfo is None or fixture_clock[0] <= original_time:
                            raise RuntimeError('Expected future aware expiry')
                        if retention.access_in_transaction(connection, attempt_id=rows[0]['attempt_id'], now=fixture_clock[0]) is not False:
                            raise RuntimeError('Expected denied access at expiry')
                        connection.commit()
                        if connection.execute('SELECT state FROM health_result_retention_windows').fetchone()[0] != 'EXPIRED':
                            raise RuntimeError('Expiration was not committed')
                finally:
                    fixture_clock[0] = original_time
                emit({'expired':True, 'fixture_clock_advanced_then_restored':True})
            elif command == 'stop':
                emit({'stopped':True}); break
            else:
                raise ValueError('Unknown fixture command')
    finally:
        server.should_exit = True; thread.join(timeout=10); listener.close()


def certificate(directory):
    # Installed global dependency only, never imported by qualification child.
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, '127.0.0.1')])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
        .not_valid_after(now+timedelta(hours=2))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), critical=False)
        .sign(key, hashes.SHA256()))
    key_path = directory/'private-key.pem'; cert_path = directory/'certificate.pem'
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()))
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return key_path, cert_path


def run(args):
    from playwright.sync_api import sync_playwright, expect
    for path in (args.backend, args.python, args.output, args.chrome):
        if path is None or not path.is_absolute():
            raise ValueError('Absolute paths required')
    old = helpers()
    output = args.output; output.mkdir(parents=True, exist_ok=False)
    front_paths = ['tests/health-lifecycle-browser.py', 'tests/health-unavailable-browser.py',
        'app/health-check/page.tsx', 'app/health-check/health-failure.ts',
        'app/health-check/health-response.ts',
        'app/health-check/health-verification.ts',
        'app/api/health-check/route.ts', 'app/api/eligibility/proxy.ts',
        'app/api/eligibility/session/route.ts', 'app/api/eligibility/email/request/route.ts',
        'app/api/eligibility/email/confirm/route.ts', 'app/i18n/messages.ts', 'vite.config.ts', 'worker/index.ts']
    back_paths = ['audit_app/health_check/__init__.py', 'audit_app/health_check/attempts.py',
        'audit_app/health_check/lifecycle_service.py', 'audit_app/api/health_check_http.py',
        'audit_app/api/eligibility_http.py', 'audit_app/api/eligibility_fastapi.py',
        'audit_app/eligibility/service.py', 'audit_app/eligibility/registry.py',
        'audit_app/eligibility/proofs.py', 'audit_app/eligibility/proof_registry.py',
        'audit_app/eligibility/identity.py', 'audit_app/storage/migrations/001_health_attempts.sql']
    if args.expired_result or args.reverify_email:
        back_paths += ['audit_app/health_check/result_retention.py',
            'audit_app/storage/migrations/001_health_result_retention.sql',
            'audit_app/storage/migrations/002_health_result_retention_immutable.sql']
    paths = [ROOT/path for path in front_paths]+[args.backend/path for path in back_paths]
    before = {str(path):old.digest(path) for path in paths}
    proof = dict(schema='health-lifecycle-browser@1', pass_=False, fixture_only=True, authorization=False,
        real_provider=False, production_activated=False, submitted_code_executed=False, env_files_loaded=False,
        eligibility_fixture=True, lifecycle_fixture=True, os_ca_modified=False)
    proof['mode'] = ('stale-response' if args.stale_response else 'reverify-email' if args.reverify_email
        else 'expired-result' if args.expired_result else 'invalid-success' if args.invalid_success else 'lost-response')
    proof['fault_injected'] = bool(args.invalid_success)
    backend = None; vite = None; health_statuses = []; failures = []; blocked = []; inspected = []
    try:
        site = f'https://127.0.0.1:{old.port()}'; lines = queue.Queue()
        with tempfile.TemporaryDirectory(prefix='sv-health-lifecycle-private-') as private_name:
            private = Path(private_name); key, cert = certificate(private)
            with ExitStack() as resources:
                # Private diagnostic logs may include synthetic verification URLs.
                # Never copy these logs into public evidence or commits.
                proof['stage'] = 'STARTING_BACKEND'
                back_log = resources.enter_context((output/'backend-private.log').open('w', encoding='utf8'))
                vite_log = resources.enter_context((output/'frontend-private.log').open('w', encoding='utf8'))
                backend = subprocess.Popen([str(args.python), str(Path(__file__).resolve()), '--backend-fixture',
                    '--backend', str(args.backend), '--fixture-dir', str(private), '--site', site]
                    + (['--expired-result'] if args.expired_result else ['--reverify-email'] if args.reverify_email else []),
                    cwd=args.backend, env=old.environment(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                    stderr=back_log, text=True, encoding='utf8', bufsize=1)
                resources.callback(old.stop_owned, backend)
                def read():
                    for line in backend.stdout:
                        lines.put(line)
                    lines.put(None)
                threading.Thread(target=read, daemon=True).start()
                def response():
                    line = lines.get(timeout=25)
                    if line is None:
                        raise RuntimeError('Fixture backend ended')
                    return json.loads(line)
                def command(value):
                    backend.stdin.write(value+'\n'); backend.stdin.flush(); return response()
                ready = response(); upstream = ready.get('upstream', '')
                if (ready.get('ready') is not True or ready.get('site') != site
                        or ready.get('eligibility') is not True or ready.get('lifecycle') is not True
                        or not UPSTREAM.fullmatch(upstream)):
                    raise RuntimeError('Fixture readiness mismatch')
                env = old.environment()
                env.update(NODE_ENV='development', NEXT_PUBLIC_SITE_ORIGIN=site,
                    NEXT_PUBLIC_STRATVERITY_API_URL=upstream, NEXT_PUBLIC_FREE_ELIGIBILITY_ENABLED='true',
                    NEXT_PUBLIC_SUPABASE_URL=site, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='fixture-not-secret',
                    WRANGLER_SEND_METRICS='false', WRANGLER_WRITE_LOGS='false', BROWSER='none')
                js = """import {createServer} from 'vite';import fs from 'node:fs';
                  const server=await createServer({envDir:process.argv[1],server:{host:'127.0.0.1',port:Number(process.argv[2]),strictPort:true,
                    https:{key:fs.readFileSync(process.argv[3]),cert:fs.readFileSync(process.argv[4])}}});
                  await server.listen();process.stdin.on('data',async data=>{if(data.toString().trim()==='stop'){await server.close();process.exit(0);}});"""
                empty_env = private/'empty-env'; empty_env.mkdir()
                proof['stage'] = 'STARTING_FRONTEND'
                vite = subprocess.Popen([shutil.which('node'), '--input-type=module', '-e', js, str(empty_env),
                    str(urlsplit(site).port), str(key), str(cert)], cwd=ROOT, env=env, stdin=subprocess.PIPE,
                    stdout=vite_log, stderr=subprocess.STDOUT, text=True, encoding='utf8')
                resources.callback(old.stop_owned, vite)
                local_tls = ssl._create_unverified_context()  # this one loopback readiness connection only
                for _ in range(90):
                    if vite.poll() is not None:
                        raise RuntimeError('Fixture frontend ended')
                    try:
                        with urlopen(site+'/api/health-check', context=local_tls, timeout=1):
                            break
                    except HTTPError as error:
                        if error.code == 405:
                            break
                    except Exception:
                        time.sleep(.5)
                else:
                    raise RuntimeError('Fixture frontend unavailable')
                with sync_playwright() as playwright, ExitStack() as browser_resources:
                    browser = playwright.chromium.launch(executable_path=str(args.chrome), headless=True,
                        args=['--disable-background-networking'])
                    browser_resources.callback(browser.close)
                    context = browser.new_context(locale='en-US', reduced_motion='reduce',
                        viewport={'width':1320,'height':1100}, ignore_https_errors=True)
                    browser_resources.callback(context.close)
                    dispatches = []; lost_response = []; injected_response = []; first_failure = []; page_errors = []
                    expired_response = []; email_denied_response = []; session_posts = []; email_requests = []
                    held_reply = []  # Real Route/APIResponse objects in private process memory only.
                    def allowed(url, websocket=False):
                        parsed = urlsplit(url)
                        return parsed.netloc == urlsplit(site).netloc and parsed.scheme == ('wss' if websocket else 'https')
                    def guard(route):
                        if not allowed(route.request.url):
                            blocked.append(urlsplit(route.request.url).hostname); route.abort(); return
                        if args.reverify_email and route.request.method == 'POST':
                            endpoint = urlsplit(route.request.url).path
                            if endpoint == '/api/eligibility/session':
                                session_posts.append(True)
                            elif endpoint == '/api/eligibility/email/request':
                                doc = json.loads(route.request.post_data_buffer or b'')
                                assert doc == {'email':'fixture@example.invalid'}
                                email_requests.append(True)
                        if urlsplit(route.request.url).path == '/api/health-check' and route.request.method == 'POST':
                            dispatches.append(hashlib.sha256(route.request.post_data_buffer or b'').hexdigest())
                            if len(dispatches) == 1:
                                # Read the real proxy response here: a UI that deliberately
                                # ignores non-OK bodies need not expose one through Chrome CDP.
                                result = route.fetch(max_redirects=0, max_retries=0, timeout=30000)
                                body = result.body()
                                assert result.status == 503
                                assert json.loads(body) == {'detail':{'code':'HEALTH_CHECK_UNAVAILABLE'}}
                                first_failure.append(hashlib.sha256(body).hexdigest())
                                route.fulfill(response=result)
                                return
                            if len(dispatches) == 2:
                                result = route.fetch(max_redirects=0, max_retries=0)
                                body = result.body()
                                if result.status != 200 or 'application/json' not in result.headers.get('content-type', ''):
                                    raise AssertionError('Lost-response fixture expected real successful JSON')
                                doc = json.loads(body)
                                if doc.get('score') != 100:
                                    raise AssertionError('Unexpected completed Health response')
                                lost_response.append(hashlib.sha256(body).hexdigest())
                                if args.invalid_success:
                                    doc['warnings'] = None
                                    injected = json.dumps(doc).encode()
                                    injected_response.append(hashlib.sha256(injected).hexdigest())
                                    # Explicit transport fault; backend still persisted the valid result.
                                    route.fulfill(status=200, content_type='application/json', body=injected)
                                    return
                                route.abort(); return
                            if len(dispatches) == 4 and args.expired_result:
                                # Capture the actual proxy body before Chrome CDP;
                                # the UI intentionally ignores non-OK bodies.
                                result = route.fetch(max_redirects=0, max_retries=0, timeout=30000)
                                body = result.body()
                                assert result.status == 410 and result.headers.get('cache-control') == 'no-store'
                                assert json.loads(body) == {'detail':{'code':'HEALTH_RESULT_EXPIRED'}}
                                expired_response.append(hashlib.sha256(body).hexdigest())
                                route.fulfill(response=result)
                                return
                            if len(dispatches) == 4 and args.reverify_email:
                                result = route.fetch(max_redirects=0, max_retries=0, timeout=30000)
                                body = result.body()
                                assert result.status == 403 and result.headers.get('cache-control') == 'no-store'
                                assert json.loads(body) == {'detail':{'code':'HEALTH_NOT_ELIGIBLE'}}
                                email_denied_response.append(hashlib.sha256(body).hexdigest())
                                route.fulfill(response=result)
                                return
                            if len(dispatches) == 4 and args.stale_response:
                                result = route.fetch(max_redirects=0, max_retries=0, timeout=30000)
                                body = result.body()
                                assert result.status == 200 and 'application/json' in result.headers.get('content-type', '')
                                assert json.loads(body).get('score') == 100
                                assert hashlib.sha256(body).hexdigest() == lost_response[0]
                                held_reply.append((route, result))
                                # Deliberately keep this exact successful reply pending until
                                # the user edits the code. No status, body or header is forged.
                                return
                        route.continue_()
                    context.route('**/*', guard)
                    context.route_web_socket('**/*', lambda route: route.connect_to_server() if allowed(route.url, True) else route.close())
                    page = context.new_page(); page.set_default_timeout(30000)
                    page.on('pageerror', lambda error: page_errors.append(type(error).__name__))
                    def observed(result):
                        if urlsplit(result.url).path == '/api/health-check':
                            health_statuses.append(result.status)
                    page.on('response', observed)
                    proof['stage'] = 'VERIFYING_EMAIL'
                    page.goto(site+'/health-check', wait_until='domcontentloaded')
                    page.wait_for_function("() => {const t=document.querySelector('textarea');return t&&Object.keys(t).some(k=>k.startsWith('__reactFiber$'));}")
                    page.get_by_label('Source language').select_option('python'); page.locator('textarea').fill(SOURCE)
                    page.locator('input[type=email]').fill('fixture@example.invalid')
                    with page.expect_response(lambda result: urlsplit(result.url).path == '/api/eligibility/email/request') as email_response:
                        page.locator('button[type=submit]').click()
                    assert email_response.value.status == 202
                    cookie = next(item for item in context.cookies() if item['name'] == '__Host-ab_session')
                    assert cookie['secure'] and cookie['httpOnly'] and cookie['path'] == '/'
                    link = command('link')['url']; parsed = urlsplit(link)
                    assert (parsed.scheme, parsed.netloc, parsed.path) == ('https', urlsplit(site).netloc, '/api/eligibility/email/confirm')
                    assert not parsed.fragment and set(parse_qs(parsed.query)) == {'token'}
                    page.goto(link, wait_until='domcontentloaded')
                    expect(page).to_have_url(site+'/health-check?email=verified')
                    email_cookie = next(item for item in context.cookies() if item['name'] == '__Host-ab_email')
                    assert email_cookie['secure'] and email_cookie['httpOnly'] and email_cookie['path'] == '/'
                    page.wait_for_function("() => {const t=document.querySelector('textarea');return t&&Object.keys(t).some(k=>k.startsWith('__reactFiber$'));}")
                    page.get_by_label('Source language').select_option('python'); page.locator('textarea').fill(SOURCE)
                    submit = page.locator('button[type=submit]')
                    if args.reverify_email:
                        expect(page.get_by_text('Email verification indicated. Access still needs server confirmation.', exact=True)).to_be_visible()
                    proof['stage'] = 'FAILED_SCAN'
                    with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as failed:
                        submit.click()
                    assert failed.value.status == 503 and len(first_failure) == 1
                    expect(page.get_by_role('alert')).to_have_text('The request could not be completed. No new score is available.')
                    expect(page.get_by_role('img', name='Score 100/100', exact=True)).to_have_count(0)
                    page.screenshot(path=str(output/'technical-failure.png'), full_page=True, mask=[page.locator('textarea')])
                    inspected.append(command('inspect'))
                    assert inspected[-1]['scans'] == 1 and inspected[-1]['attempts'][0]['status'] == 'FAILED_TECHNICAL'
                    proof['stage'] = 'INVALID_SUCCESS' if args.invalid_success else 'LOST_REPLY'
                    if args.invalid_success:
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as invalid:
                            submit.click()
                        assert invalid.value.status == 200 and len(injected_response) == 1
                    else:
                        with page.expect_event('requestfailed', predicate=lambda request:
                                urlsplit(request.url).path == '/api/health-check') as lost:
                            submit.click()
                        assert lost.value.failure
                    expect(page.get_by_role('alert')).to_have_text('The request could not be completed. No new score is available.', timeout=15000)
                    assert len(lost_response) == 1
                    expect(page.get_by_role('img', name=re.compile(r'^Score '))).to_have_count(0)
                    expect(page.get_by_role('heading', name='Share your score', exact=True)).to_have_count(0)
                    expect(page.get_by_role('button', name='Download the card', exact=True)).to_have_count(0)
                    page.screenshot(path=str(output/'response-lost.png'), full_page=True, mask=[page.locator('textarea')])
                    inspected.append(command('inspect'))
                    assert inspected[-1]['scans'] == 2 and inspected[-1]['attempts'][0]['status'] == 'SUCCEEDED'
                    proof['stage'] = 'CACHED_REPLY'
                    with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as cached:
                        submit.click()
                    cached_body = cached.value.body(); cached_doc = json.loads(cached_body)
                    assert cached.value.status == 200 and cached_doc['score'] == 100 and cached_doc['verdict'] == 'Excellent'
                    assert hashlib.sha256(cached_body).hexdigest() == lost_response[0]
                    expect(page.get_by_role('img', name='Score 100/100', exact=True)).to_be_visible()
                    expect(page.get_by_role('alert')).to_have_count(0)
                    expect(page.get_by_role('heading', name='Share your score', exact=True)).to_be_visible()
                    expect(page.get_by_role('button', name='Download the card', exact=True)).to_be_visible()
                    expect(page.get_by_text('This code diagnostic is not a backtest. Choose an audit scope to see the available analyses.', exact=True)).to_be_visible()
                    expect(page.locator('p').filter(has_text='Crash-Test Express à 49€.')).to_have_count(0)
                    expect(page.get_by_role('link', name='Continue to a verifiable audit from €19 excl. tax')).to_have_attribute('href', '/configure')
                    page.screenshot(path=str(output/'cached-success.png'), full_page=True, mask=[page.locator('textarea')])
                    if args.stale_response:
                        edited_source = SOURCE+'# edited, not submitted\n'
                        def expect_no_result():
                            expect(page.get_by_role('img', name=re.compile(r'^Score '))).to_have_count(0)
                            expect(page.get_by_role('heading', name='Share your score', exact=True)).to_have_count(0)
                            expect(page.get_by_role('button', name='Download the card', exact=True)).to_have_count(0)
                            expect(page.get_by_role('alert')).to_have_count(0)
                        # First prove that an edit clears a score already displayed,
                        # not merely the normal clear performed when submitting.
                        page.locator('textarea').fill(edited_source)
                        expect_no_result()
                        assert len(dispatches) == 3
                        page.locator('textarea').fill(SOURCE)
                        proof['edit_hides_result'] = True
                        proof['stage'] = 'HOLDING_REAL_CACHED_REPLY'
                        with page.expect_request(lambda request: urlsplit(request.url).path == '/api/health-check'):
                            submit.click()
                        # The browser request event precedes the guard's completed
                        # real route.fetch(). Pump Playwright without fabricating a
                        # reply, swallowing route errors or editing before fetch ends.
                        held_deadline = time.monotonic()+30
                        while not held_reply and time.monotonic() < held_deadline:
                            page.wait_for_timeout(25)
                        assert len(dispatches) == 4 and len(held_reply) == 1
                        page.locator('textarea').fill(edited_source)
                        expect_no_result()
                        route, actual_reply = held_reply[0]
                        delivered_body_sha = hashlib.sha256(actual_reply.body()).hexdigest()
                        assert delivered_body_sha == hashlib.sha256(cached_body).hexdigest()
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as late:
                            route.fulfill(response=actual_reply)
                        assert late.value.status == 200
                        # Playwright's response event observes status/headers; the
                        # requestfinished event additionally requires body completion.
                        # The UI rejects this obsolete operation before reading JSON.
                        # Do not require Chrome to consume its body, nor infer why a
                        # completion event was absent in the earlier fixture run.
                        # This is exact transport delivery, not proof of page body-read.
                        page.wait_for_timeout(500)
                        expect_no_result()
                        assert len(dispatches) == 4
                        proof.update(stale_response_ignored=True,
                            stale_response_body_sha256=delivered_body_sha,
                            obsolete_body_read_by_page_claimed=False,
                            edited_code_not_submitted=True)
                        page.screenshot(path=str(output/'stale-cleared.png'), full_page=True, mask=[page.locator('textarea')])
                        inspected.append(command('inspect'))
                        assert inspected[-1]['scans'] == 2 and inspected[-1]['grants'] == inspected[-1]['rows'] == 1
                        page.locator('textarea').fill(SOURCE)
                        proof['stage'] = 'CURRENT_EXPLICIT_CACHE_REQUEST'
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as current:
                            submit.click()
                        assert current.value.status == 200 and current.value.body() == cached_body
                        expect(page.get_by_role('img', name='Score 100/100', exact=True)).to_be_visible()
                        expect(page.get_by_role('heading', name='Share your score', exact=True)).to_be_visible()
                        expect(page.get_by_role('button', name='Download the card', exact=True)).to_be_visible()
                        expect(page.get_by_role('alert')).to_have_count(0)
                        page.screenshot(path=str(output/'current-recovered.png'), full_page=True, mask=[page.locator('textarea')])
                        page.get_by_label('Source language').select_option('mql5')
                        expect_no_result()
                        page.wait_for_timeout(500)
                        expect_no_result()
                        assert len(dispatches) == 5
                        proof['language_change_hides_result'] = True
                    if args.reverify_email:
                        proof['stage'] = 'EMAIL_PROOF_EXPIRED'
                        published = command('inspect'); inspected.append(published)
                        session_before = next(item for item in context.cookies() if item['name'] == '__Host-ab_session')
                        email_before = next(item for item in context.cookies() if item['name'] == '__Host-ab_email')
                        assert command('advance-email') == {'advanced_hours':13,'identity_and_retention_stable':True}
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as rejected:
                            submit.click()
                        assert rejected.value.status == 403 and len(email_denied_response) == 1
                        expect(page.get_by_role('alert')).to_have_text('Please verify your access by email. This step does not guarantee access to the diagnostic.')
                        expect(page.get_by_role('img', name=re.compile(r'^Score '))).to_have_count(0)
                        expect(page.get_by_role('heading', name='Share your score', exact=True)).to_have_count(0)
                        expect(page.get_by_role('button', name='Download the card', exact=True)).to_have_count(0)
                        expect(page.locator('input[type=email]')).to_be_visible()
                        expect(page.get_by_text('Email verification indicated. Access still needs server confirmation.', exact=True)).to_have_count(0)
                        assert next(item for item in context.cookies() if item['name'] == '__Host-ab_email') == email_before
                        page.wait_for_timeout(500)  # No automatic request following the authorization failure.
                        assert len(dispatches) == 4
                        assert len(session_posts) == len(email_requests) == 1
                        page.screenshot(path=str(output/'reverification-required.png'), full_page=True,
                            mask=[page.locator('textarea'), page.locator('input[type=email]')])
                        proof['stage'] = 'REVERIFYING_SAME_SESSION'
                        page.locator('input[type=email]').fill('fixture@example.invalid')
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/eligibility/email/request') as second_email:
                            submit.click()
                        assert second_email.value.status == 202
                        assert len(session_posts) == 1 and len(email_requests) == 2
                        link2 = command('link')['url']; parsed2 = urlsplit(link2)
                        assert (parsed2.scheme, parsed2.netloc, parsed2.path) == ('https', urlsplit(site).netloc, '/api/eligibility/email/confirm')
                        assert set(parse_qs(parsed2.query)) == {'token'} and not parsed2.fragment and link2 != link
                        page.goto(link2, wait_until='domcontentloaded')
                        expect(page).to_have_url(site+'/health-check?email=verified')
                        session_after = next(item for item in context.cookies() if item['name'] == '__Host-ab_session')
                        email_after = next(item for item in context.cookies() if item['name'] == '__Host-ab_email')
                        assert session_after == session_before and email_after['value'] != email_before['value']
                        page.wait_for_function("() => {const t=document.querySelector('textarea');return t&&Object.keys(t).some(k=>k.startsWith('__reactFiber$'));}")
                        page.get_by_label('Source language').select_option('python'); page.locator('textarea').fill(SOURCE)
                        proof['stage'] = 'RECOVERED_CACHE'
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as recovered:
                            page.locator('button[type=submit]').click()
                        assert recovered.value.status == 200 and recovered.value.body() == cached_body
                        expect(page.get_by_role('img', name='Score 100/100', exact=True)).to_be_visible()
                        expect(page.get_by_role('alert')).to_have_count(0)
                        page.screenshot(path=str(output/'reverified-cache.png'), full_page=True, mask=[page.locator('textarea')])
                        proof.update(session_cookie_exactly_preserved=True,email_proof_changed=True,
                            fixture_clock_advanced_hours=13,expired_email_cookie_not_removed=True,
                            identity_and_retention_stable=True,reverification_session_posts=1,
                            reverification_email_requests=2,public_session_renewal_claimed=False,
                            real_email_denied_response_sha256=email_denied_response[0])
                    if args.expired_result:
                        published = command('inspect'); inspected.append(published)
                        assert len(published['retention_windows']) == 1
                        assert published['retention_windows'][0]['state'] == 'PUBLISHED'
                        assert published['retention_windows'][0]['result_sha'] == published['attempts'][0]['result_sha']
                        expiry_control = command('expire')
                        assert expiry_control == {'expired':True, 'fixture_clock_advanced_then_restored':True}
                        proof['fixture_clock_advanced_then_restored'] = True
                        proof['public_session_renewal_claimed'] = False
                        proof['stage'] = 'EXPIRED_REPLY'
                        with page.expect_response(lambda result: urlsplit(result.url).path == '/api/health-check') as expired:
                            submit.click()
                        assert expired.value.status == 410 and len(expired_response) == 1
                        expect(page.get_by_role('alert')).to_have_text('The access period for this result has expired. No new score is available.')
                        expect(page.get_by_role('img', name=re.compile(r'^Score '))).to_have_count(0)
                        expect(page.get_by_role('heading', name='Share your score', exact=True)).to_have_count(0)
                        expect(page.get_by_role('button', name='Download the card', exact=True)).to_have_count(0)
                        page.screenshot(path=str(output/'expired-result.png'), full_page=True, mask=[page.locator('textarea')])
                    final = command('inspect'); inspected.append(final)
                    assert final['scans'] == 2 and final['grants'] == final['rows'] == 1
                    assert final['messages'] == (2 if args.reverify_email else 1)
                    assert len(final['attempts']) == 1 and final['attempts'][0]['status'] == 'SUCCEEDED'
                    assert final['attempts'][0]['attempts'] == final['attempts'][0]['generation'] == 2
                    if args.expired_result:
                        assert len(final['retention_windows']) == 1 and final['retention_windows'][0]['state'] == 'EXPIRED'
                        assert {k:v for k,v in final['retention_windows'][0].items() if k != 'state'} == {
                            k:v for k,v in published['retention_windows'][0].items() if k != 'state'}
                    if args.reverify_email:
                        assert final['session_posts'] == 1 and final['email_requests'] == 2
                        assert final['identity_and_retention_stable'] is True
                        assert final['retention_windows'] == published['retention_windows']
                        assert len(session_posts) == 1 and len(email_requests) == 2
                    expected_statuses = ([503, 200, 200, 200] if args.stale_response else
                        [503, 200, 403, 200] if args.reverify_email else
                        [503, 200, 410] if args.expired_result else
                        [503, 200, 200] if args.invalid_success else [503, 200])
                    expected_dispatches = 5 if args.reverify_email or args.stale_response else (4 if args.expired_result else 3)
                    assert len(dispatches) == expected_dispatches and len(set(dispatches)) == 1 and health_statuses == expected_statuses and not page_errors
                    proof.update(pass_=True, stage='COMPLETE', health_browser_statuses=health_statuses, dispatches=expected_dispatches,
                        real_failure_response_sha256=first_failure[0],
                        identical_request_hashes=True,
                        cached_response_sha256=hashlib.sha256(cached_body).hexdigest(), inspections=inspected,
                        session_cookie_secure_httponly=True, email_cookie_secure_httponly=True,
                        captured_messages=2 if args.reverify_email else 1, browser_errors=page_errors, blocked_requests=len(blocked),
                        source_sha256=hashlib.sha256(SOURCE.encode()).hexdigest())
                    if args.invalid_success:
                        assert injected_response[0] != lost_response[0]
                        proof.update(original_success_sha256=lost_response[0],
                                     injected_success_sha256=injected_response[0], mutated_field='warnings')
                    else:
                        proof['real_lost_response_sha256'] = lost_response[0]
                    if args.expired_result:
                        proof['real_expired_response_sha256'] = expired_response[0]
                assert command('stop') == {'stopped':True}; backend.wait(timeout=15)
                assert backend.returncode == 0
                old.stop_owned(vite); assert vite.returncode == 0
    except Exception as error:
        proof.update(pass_=False, failure_type=type(error).__name__)
        raise
    finally:
        old.stop_owned(vite); old.stop_owned(backend)
        proof.update(health_browser_statuses=health_statuses, inspections=inspected,
            owned_process_exit_codes={'frontend':vite.poll() if vite is not None else None,
                                      'backend':backend.poll() if backend is not None else None})
        after = {str(path):old.digest(path) for path in paths}
        proof['input_pins_stable'] = before == after
        proof['input_pins'] = {('front/'+str(path.relative_to(ROOT)) if path.is_relative_to(ROOT)
            else 'backend/'+str(path.relative_to(args.backend))):before[str(path)] for path in paths}
        if before != after:
            proof.update(pass_=False, pin_failure=True)
        (output/'proof.json').write_text(json.dumps(proof, indent=2), encoding='utf8')
        print(str(output), flush=True)
    if not proof['pass_']:
        raise RuntimeError('Health lifecycle browser fixture not qualified')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend-fixture', action='store_true'); parser.add_argument('--site')
    parser.add_argument('--backend', type=Path, required=True); parser.add_argument('--python', type=Path)
    parser.add_argument('--fixture-dir', type=Path); parser.add_argument('--output', type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--invalid-success', action='store_true', help='Inject malformed transport JSON after real persisted success')
    modes.add_argument('--expired-result', action='store_true', help='Observe expiry in the trusted fixture, restore clock, then verify real HTTP410')
    modes.add_argument('--reverify-email', action='store_true', help='Advance email proof13h and reverify on the exact same session without new scan')
    modes.add_argument('--stale-response', action='store_true', help='Hold a real cached reply until code edit, then recover with explicit unchanged-source submission')
    parser.add_argument('--chrome', type=Path, default=Path(r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
    args = parser.parse_args()
    backend_fixture(args) if args.backend_fixture else run(args)
