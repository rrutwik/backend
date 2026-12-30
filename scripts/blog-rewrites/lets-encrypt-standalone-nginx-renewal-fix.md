I set up a Let's Encrypt certificate with Certbot's standalone mode on a server that also ran Nginx. It worked on the first day and failed at renewal. This is why that happens, and how to change the renewal method without starting again.

## Why it fails later

In standalone mode, Certbot starts its own small web server on port 80 to prove that you control the domain. That needs port 80 to be free.

During setup, it's easy to stop Nginx for a minute:

```bash
sudo systemctl stop nginx
sudo certbot certonly --standalone -d api.example.com
sudo systemctl start nginx
```

Certbot remembers this method for renewals. Weeks later it runs by itself, tries to open port 80, finds Nginx there and fails. The site keeps working until the certificate expires, so you may not notice.

## Check whether you have this problem

```bash
sudo grep authenticator /etc/letsencrypt/renewal/api.example.com.conf
```

If it says `standalone` and Nginx is always running, renewal will fail. Confirm it with a test that doesn't change your certificate:

```bash
sudo certbot renew --dry-run
```

## The fix: let Nginx answer

With the webroot method, Certbot writes a small file into a folder, and Nginx serves it. Nothing has to stop.

Create the folder:

```bash
sudo mkdir -p /var/www/certbot
```

Serve it from the port 80 block:

```nginx
server {
  listen 80;
  server_name api.example.com;

  location /.well-known/acme-challenge/ {
    root /var/www/certbot;
  }

  location / {
    return 301 https://$host$request_uri;
  }
}
```

Let's Encrypt does follow redirects, so sending everything to HTTPS can work too. I keep the exception because it is easier to test, and because it still works when the HTTPS side is broken.

Test it before you involve Certbot:

```bash
sudo nginx -t && sudo systemctl reload nginx

sudo mkdir -p /var/www/certbot/.well-known/acme-challenge
echo ok | sudo tee /var/www/certbot/.well-known/acme-challenge/test
curl -i http://api.example.com/.well-known/acme-challenge/test
sudo rm /var/www/certbot/.well-known/acme-challenge/test
```

You want `200 OK` and the word `ok`.

## Change the renewal method

Recent versions of Certbot can change the saved settings of a certificate you already have:

```bash
sudo certbot reconfigure --cert-name api.example.com \
  --webroot -w /var/www/certbot
```

It does a test renewal before it saves the change. If your version doesn't have `reconfigure`, request the certificate again with the new method:

```bash
sudo certbot certonly --webroot -w /var/www/certbot -d api.example.com
```

Certbot's Nginx plugin (`--nginx`) is another good choice. It handles the challenge for you, but it edits your Nginx config while it runs. I prefer webroot because I can see everything it does.

## Reload Nginx after a renewal

Nginx keeps using the old certificate until it reloads. A deploy hook runs only after a successful renewal:

```bash
sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh > /dev/null <<'EOF'
#!/bin/sh
systemctl reload nginx
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
```

Without this, the renewal can succeed and visitors still get an expired certificate.

## Check that renewals run

```bash
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

The first shows that something will start the renewal. The second shows that it will work.

## Monitor the expiry date yourself

Let's Encrypt [ended its expiry emails](https://letsencrypt.org/2025/06/26/expiration-notification-service-has-ended/) on 4 June 2025. Adding an email address to Certbot no longer gives you a warning.

Many uptime services can watch the expiry date. You can also check it with one command, which fails if the certificate expires within 14 days:

```bash
echo | openssl s_client -servername api.example.com \
  -connect api.example.com:443 2>/dev/null \
  | openssl x509 -noout -checkend 1209600
```

Run it from a different machine, so that you also hear about it when the server itself has a problem. This checks the certificate that visitors get, so it also catches a missing Nginx reload.

## Key takeaway

Getting a certificate and renewing it are two different jobs. If Nginx owns port 80, let Nginx answer the challenge, run `certbot renew --dry-run` on the first day, and watch the expiry date with something other than Let's Encrypt's emails.
