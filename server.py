import http.server
import socketserver
import os

PORT = int(os.environ.get('PORT', 8085))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))

class CustomHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        # Serve from the directory containing this script
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        # Add basic cache-control and CORS headers for standard web development
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def do_POST(self):
        if self.path == '/api/log_busyness':
            content_length = int(self.headers['Content-Length'])
            post_data = self.rfile.read(content_length)
            
            import json
            import datetime
            
            try:
                data = json.loads(post_data.decode('utf-8'))
                
                # Enrich with backend timestamp
                data['timestamp'] = datetime.datetime.now().isoformat()
                
                log_file_path = os.path.join(DIRECTORY, 'busyness_history.jsonl')
                with open(log_file_path, 'a', encoding='utf-8') as f:
                    f.write(json.dumps(data) + '\n')
                
                # Send success response
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                response = {"status": "success", "message": "Busyness logged successfully"}
                self.wfile.write(json.dumps(response).encode('utf-8'))
                return
            except Exception as e:
                self.send_response(400)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                response = {"status": "error", "message": str(e)}
                self.wfile.write(json.dumps(response).encode('utf-8'))
                return
        
        # Call default behavior (returns 501 for POST generally)
        super().do_POST()

if __name__ == '__main__':
    # Bind to 0.0.0.0 to accept incoming public web traffic
    with socketserver.TCPServer(("0.0.0.0", PORT), CustomHTTPRequestHandler) as httpd:
        print(f"UMass Busyness Tracker running on port {PORT}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopping server...")
