# encoding: utf-8
require 'socket'
require 'uri'
require 'json'

PORT = (ARGV[0] || 8765).to_i
ROOT = File.expand_path(__dir__)

MIME = {
  '.html' => 'text/html; charset=utf-8',
  '.css'  => 'text/css; charset=utf-8',
  '.js'   => 'application/javascript; charset=utf-8',
  '.json' => 'application/json; charset=utf-8',
  '.csv'  => 'text/csv; charset=utf-8',
  '.sql'  => 'text/plain; charset=utf-8',
  '.svg'  => 'image/svg+xml',
  '.png'  => 'image/png',
  '.jpg'  => 'image/jpeg',
  '.jpeg' => 'image/jpeg',
  '.webp' => 'image/webp',
  '.ico'  => 'image/x-icon'
}.freeze

def read_public_env_config
  env_path = File.join(ROOT, '.env')
  env = {}
  if File.file?(env_path)
    File.readlines(env_path, encoding: 'UTF-8').each do |line|
      line = line.strip
      next if line.empty? || line.start_with?('#')
      k, v = line.split('=', 2)
      next unless k && v
      env[k.strip] = v.strip.gsub(/\A['"]|['"]\z/, '')
    end
  end

  {
    supabaseUrl: (ENV['SUPABASE_URL'] || env['SUPABASE_URL'] || '').strip.sub(%r{/+\z}, ''),
    supabaseAnonKey: (ENV['SUPABASE_ANON_KEY'] || env['SUPABASE_ANON_KEY'] || '').strip,
    storageBucket: (ENV['SUPABASE_STORAGE_BUCKET'] || env['SUPABASE_STORAGE_BUCKET'] || 'tomica-photos').strip
  }
end

def send_response(sock, status, content_type, body, head_only: false)
  body_bin = body.b
  headers = [
    "HTTP/1.1 #{status}",
    "Content-Type: #{content_type}",
    "Content-Length: #{body_bin.bytesize}",
    'Cache-Control: no-cache',
    'Connection: close',
    '',
    ''
  ].join("\r\n")
  sock.write(headers)
  sock.write(body_bin) unless head_only
end

server = TCPServer.new('127.0.0.1', PORT)
$stdout.sync = true
puts "TOMICA Vault server running at http://localhost:#{PORT}/"

loop do
  client = server.accept
  Thread.new(client) do |sock|
    begin
      request_line = sock.gets
      next unless request_line
      method, raw_path = request_line.split(' ')
      while (line = sock.gets) && line != "\r\n"; end

      path_only = URI.decode_www_form_component((raw_path || '/').split('?').first)
      head_only = (method == 'HEAD')

      # 安全提供公開 Supabase 前端設定（每次即時讀取 .env）
      if path_only == '/api/config.json'
        send_response(sock, '200 OK', 'application/json; charset=utf-8', JSON.generate(read_public_env_config), head_only: head_only)
        next
      end

      # 禁止直接存取 .env 檔案
      if File.basename(path_only).start_with?('.env')
        send_response(sock, '403 Forbidden', 'text/plain; charset=utf-8', '403 Forbidden', head_only: head_only)
        next
      end

      path_only = '/index.html' if path_only == '/'
      file_path = File.expand_path(File.join(ROOT, path_only))

      if file_path.start_with?(ROOT) && File.file?(file_path)
        body = File.binread(file_path)
        ext = File.extname(file_path).downcase
        ctype = MIME[ext] || 'application/octet-stream'
        send_response(sock, '200 OK', ctype, body, head_only: head_only)
      else
        send_response(sock, '404 Not Found', 'text/plain; charset=utf-8', '404 Not Found', head_only: head_only)
      end
    rescue => e
      warn "Request error: #{e.message}"
    ensure
      sock.close rescue nil
    end
  end
end
