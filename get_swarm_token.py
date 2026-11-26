"""Authorize Swarm locally and save only the access token beside this script."""
import getpass
import json
import os
from pathlib import Path
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer


def main():
    redirect_uri = 'http://localhost:8765/callback'
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        client_id = getpass.getpass('Foursquare client ID (hidden): ').strip()
        client_secret = getpass.getpass('Foursquare client secret (hidden): ').strip()
    if not client_id or not client_secret:
        raise SystemExit('Both credentials are required.')
    state = secrets.token_urlsafe(24)
    result = {}

    class CallbackHandler(BaseHTTPRequestHandler):
        timeout = 5

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            params = urllib.parse.parse_qs(parsed.query)
            if parsed.path != '/callback' or params.get('state') != [state]:
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b'Invalid callback. Return to Terminal.')
                return
            result['code'] = params.get('code', [''])[0]
            result['error'] = params.get('error', [''])[0]
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'Authorization received. Return to Terminal.')

        def log_message(self, *args):
            pass

    class NoRedirects(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, request, fp, code, msg, headers, newurl):
            return None

    opener = urllib.request.build_opener(NoRedirects())

    def read_json(url, headers=None):
        request = urllib.request.Request(url, headers=headers or {})
        with opener.open(request, timeout=30) as response:
            return json.load(response)

    auth_url = 'https://foursquare.com/oauth2/authenticate?' + urllib.parse.urlencode({
        'client_id': client_id, 'response_type': 'code',
        'redirect_uri': redirect_uri, 'state': state,
    })
    with HTTPServer(('localhost', 8765), CallbackHandler) as server:
        server.timeout = 1
        print('Authorize your Swarm account in the browser. Waiting up to five minutes.')
        if not webbrowser.open(auth_url):
            raise SystemExit('Could not open a browser. Check your default browser and rerun.')
        deadline = time.monotonic() + 300
        while not result and time.monotonic() < deadline:
            server.handle_request()
    if not result.get('code'):
        raise SystemExit('No authorization code received. Check the browser and rerun.')

    token_url = 'https://foursquare.com/oauth2/access_token?' + urllib.parse.urlencode({
        'client_id': client_id, 'client_secret': client_secret,
        'grant_type': 'authorization_code', 'redirect_uri': redirect_uri,
        'code': result['code'],
    })
    try:
        token = read_json(token_url).get('access_token')
        if not isinstance(token, str) or not token or any(char.isspace() for char in token):
            raise SystemExit('Foursquare returned no access token.')
        data = read_json(
            'https://api.foursquare.com/v2/users/self/checkins?v=20231010&limit=1&offset=0',
            {'Authorization': 'Bearer ' + token},
        )
        items = data.get('response', {}).get('checkins', {}).get('items')
        if data.get('meta', {}).get('code') != 200 or not isinstance(items, list):
            raise SystemExit('Check-in access could not be confirmed.')
    except urllib.error.HTTPError as error:
        raise SystemExit('Foursquare returned HTTP ' + str(error.code) + '. Credentials omitted.') from None
    except urllib.error.URLError:
        raise SystemExit('Connection failed. Check your network and rerun.') from None

    output_path = Path(__file__).resolve().with_name('swarm-access-token.txt')
    # Exclusive creation avoids overwriting an existing token or following a symlink.
    try:
        descriptor = os.open(output_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise SystemExit('swarm-access-token.txt already exists. Move or remove it before rerunning.') from None
    with os.fdopen(descriptor, 'w') as output:
        output.write(token + '\n')
    print('SUCCESS. Check-in access confirmed.')
    print('Token saved to ' + str(output_path))
    print('Copy its contents into the FOURSQUARE_ACCESS_TOKEN Script Property.')
    print('Keep the token private. The client secret was not saved.')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit('\nCancelled.') from None
    except (EOFError, getpass.GetPassWarning):
        raise SystemExit('Run this helper in an interactive terminal with hidden input.') from None
    except Exception:
        raise SystemExit('Authorization failed. Check the project settings, network, localhost port, and token file permissions.') from None
