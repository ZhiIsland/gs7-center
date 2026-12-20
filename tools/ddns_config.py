"""Offline provisioning for ddns-go v6.18.2, one Cloudflare or DNSPod A record.

Run python3 -B tools/ddns_config.py OUTPUT with a UTF-8 JSON object on
non-interactive stdin. Cloudflare takes "domain" and "token". DNSPod takes
"provider" set to "dnspod", "domain", "id" and "secret". Use a new
path in an existing private directory outside the checkout. The resulting
JSON is also YAML and contains a plaintext secret. No network access.
"""
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys

if __package__:
    from .ddns_prepare import parent
else:
    from ddns_prepare import parent

INPUT_LIMIT = 2048
LABEL = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?')


def _encode(domain, dns):
    """Emit the exact byte layout checked by the service before launch."""
    if not isinstance(domain, str) or len(domain) > 253:
        raise ValueError('invalid domain')
    labels = domain.split('.')
    if (len(labels) < 2 or not re.fullmatch('[a-z]{2,63}', labels[-1])
            or not all(LABEL.fullmatch(label) for label in labels)):
        raise ValueError('invalid domain')
    config = {'dnsconf': [{
        'ipv4': {'enable': True, 'gettype': 'url', 'url': 'https://api.ipify.org',
                 'domains': [domain]},
        'ipv6': {'enable': False},
        'dns': dns,
    }], 'notallowwanaccess': True}
    return (json.dumps(config, separators=(',', ':')) + '\n').encode('ascii')


def build_config(domain, token):
    # v6.18.2 dns/cloudflare.go uses DNS.Secret as the Bearer token.
    if not isinstance(token, str) or not re.fullmatch('[A-Za-z0-9_-]{40}', token):
        raise ValueError('invalid token')
    return _encode(domain, {'name': 'cloudflare', 'secret': token})


def build_dnspod(domain, token_id, secret):
    # v6.18.2 dns/dnspod.go sends DNS.ID + "," + DNS.Secret as login_token.
    if not isinstance(token_id, str) or not re.fullmatch('[1-9][0-9]{0,9}', token_id):
        raise ValueError('invalid token ID')
    if not isinstance(secret, str) or not re.fullmatch('[A-Za-z0-9]{32}', secret):
        raise ValueError('invalid secret')
    return _encode(domain, {'name': 'dnspod', 'id': token_id, 'secret': secret})


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate key')
    return result


def parse(raw):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= INPUT_LIMIT:
        raise ValueError('invalid input length')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise ValueError('invalid JSON') from None


def validate_config(raw):
    """Forbid even ignored fields, alternate encodings and trailing documents."""
    try:
        entry = parse(raw)['dnsconf'][0]
        domain, dns = entry['ipv4']['domains'][0], entry['dns']
        if dns['name'] == 'dnspod':
            expected = build_dnspod(domain, dns['id'], dns['secret'])
        elif dns['name'] == 'cloudflare':
            expected = build_config(domain, dns['secret'])
        else:
            raise ValueError('unsupported provider')
    except (IndexError, KeyError, TypeError, ValueError):
        raise ValueError('invalid configuration') from None
    if raw != expected:
        raise ValueError('noncanonical configuration')


def publish(path, data):
    validate_config(data)
    with parent(path) as directory:
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError('private directory required')
        stage = '.config-' + secrets.token_hex(16)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(stage, flags, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, 'wb') as stream:
                os.fchmod(stream.fileno(), 0o600)
                if stream.write(data) != len(data):
                    raise OSError('short write')
                stream.flush()
                os.fsync(stream.fileno())
            os.link(stage, path.name, src_dir_fd=directory, dst_dir_fd=directory,
                    follow_symlinks=False)
        finally:
            os.unlink(stage, dir_fd=directory)


def main():
    # Never echo input, argv, file paths or parser diagnostics.
    if len(sys.argv) != 2 or sys.argv[1].startswith('-') or sys.stdin.isatty():
        print('Usage: ddns_config.py OUTPUT < private-input.json', file=sys.stderr)
        return 2
    try:
        values = parse(sys.stdin.buffer.read(INPUT_LIMIT + 1))
        if not isinstance(values, dict):
            raise ValueError('invalid input')
        if values.keys() == {'domain', 'token'}:
            data = build_config(values['domain'], values['token'])
        elif (values.keys() == {'provider', 'domain', 'id', 'secret'}
              and values['provider'] == 'dnspod'):
            data = build_dnspod(values['domain'], values['id'], values['secret'])
        else:
            raise ValueError('invalid fields')
    except (ValueError, OSError):
        print('Invalid input. Check the domain and Cloudflare or DNSPod credentials.', file=sys.stderr)
        return 2
    try:
        publish(Path(sys.argv[1]), data)
    except (OSError, ValueError):
        print('Cannot publish. Use a new path in a private 0700 directory.', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
